import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cdk from 'aws-cdk-lib';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import type { Construct } from 'constructs';
import { APP_ID, TOKEN_HEADER } from '../../shared/types.js';
import { securityHeadersPolicy } from './csp.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LOCAL_DEV_URL = 'http://localhost:5173';
/** 地図のタイル (OpenStreetMap)。画面の CSP で画像の読み込みを許可する */
export const TILE_ORIGIN = 'https://tile.openstreetmap.org';

/**
 * API Gateway のアクセスログの形 (wakalabo-apps/infra/lib/apps-stack.ts の ACCESS_LOG_FORMAT と同じ)。
 * URL のパスやクエリと本文は残さない。招待リンクのトークンはヘッダーで送るので、ここには入らない
 */
const ACCESS_LOG_FORMAT = JSON.stringify({
  t: '$context.requestTimeEpoch',
  id: '$context.requestId',
  route: '$context.routeKey',
  status: '$context.status',
  latency: '$context.responseLatency',
  ilatency: '$context.integrationLatency',
  sub: '$context.authorizer.claims.sub',
  ip: '$context.identity.sourceIp',
  ua: '$context.identity.userAgent',
  err: '$context.error.message',
  ierr: '$context.integrationErrorMessage',
})
  .replace('"$context.status"', '$context.status')
  .replace('"$context.responseLatency"', '$context.responseLatency');

export interface MappyStackProps extends cdk.StackProps {
  /** 独自ドメイン (mappy.wakalabo.net)。certificateArn (us-east-1 の ACM) とセットで指定 */
  domainName?: string;
  certificateArn?: string;
}

export class MappyStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: MappyStackProps = {}) {
    super(scope, id, props);

    if (!!props.domainName !== !!props.certificateArn) throw new Error('domainName と certificateArn は両方指定してください');
    if (props.certificateArn && !props.certificateArn.startsWith('arn:aws:acm:us-east-1:')) {
      throw new Error('CloudFront で使う証明書は us-east-1 で作成したものを指定してください');
    }

    // ---------- W-SSO (wakalabo-apps が SSM に書いた値を読む) ----------
    const userPoolId = ssm.StringParameter.valueForStringParameter(this, '/wakalabo/auth/user-pool-id');
    const wssoClientId = ssm.StringParameter.valueForStringParameter(this, '/wakalabo/auth/wsso-client-id');
    const ssoUrl = ssm.StringParameter.valueForStringParameter(this, '/wakalabo/auth/sso-url');
    const logUrl = ssm.StringParameter.valueForStringParameter(this, '/wakalabo/log/events-url');

    // ---------- データ (DynamoDB) ----------
    const table = new dynamodb.TableV2(this, 'Table', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      // スタックを消しても、旅行のデータは残す
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      deletionProtection: true,
    });

    // ---------- 画面 (S3 + CloudFront) ----------
    const siteBucket = new s3.Bucket(this, 'SiteBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    const securityHeaders = securityHeadersPolicy(this, 'SecurityHeaders', {
      distDir: path.join(root, 'web/dist'),
      region: this.region,
      img: [TILE_ORIGIN],
    });
    const distribution = new cloudfront.Distribution(this, 'Distribution', {
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: securityHeaders,
      },
      defaultRootObject: 'index.html',
      errorResponses: [403, 404].map((httpStatus) => ({ httpStatus, responseHttpStatus: 200, responsePagePath: '/index.html' })),
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200,
      ...(props.domainName &&
        props.certificateArn && {
          domainNames: [props.domainName],
          certificate: acm.Certificate.fromCertificateArn(this, 'Certificate', props.certificateArn),
        }),
    });
    const cloudfrontUrl = `https://${distribution.distributionDomainName}`;
    const siteUrls = props.domainName ? [`https://${props.domainName}`, cloudfrontUrl] : [cloudfrontUrl];
    const localDev = [true, 'true'].includes(this.node.tryGetContext('localDev'));

    // ---------- API (API Gateway + Lambda) ----------
    const fn = new nodejs.NodejsFunction(this, 'ApiFunction', {
      entry: path.join(root, 'api/src/handler.ts'),
      projectRoot: root,
      depsLockFilePath: path.join(root, 'package-lock.json'),
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(10),
      environment: { TABLE_NAME: table.tableName, NODE_OPTIONS: '--enable-source-maps' },
      bundling: { minify: true, sourceMap: true, externalModules: [] },
      logGroup: new logs.LogGroup(this, 'ApiLogs', {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
    });
    table.grantReadWriteData(fn);

    const authorizer = new HttpJwtAuthorizer('WssoAuthorizer', `https://cognito-idp.${this.region}.amazonaws.com/${userPoolId}`, {
      jwtAudience: [wssoClientId],
    });
    const api = new apigw.HttpApi(this, 'HttpApi', {
      defaultAuthorizer: authorizer,
      corsPreflight: {
        allowOrigins: [...siteUrls, ...(localDev ? [LOCAL_DEV_URL] : [])],
        allowMethods: [apigw.CorsHttpMethod.GET, apigw.CorsHttpMethod.POST, apigw.CorsHttpMethod.PUT, apigw.CorsHttpMethod.DELETE],
        allowHeaders: ['authorization', 'content-type', TOKEN_HEADER],
        maxAge: cdk.Duration.hours(1),
      },
    });
    const integration = new HttpLambdaIntegration('ApiIntegration', fn);
    const { GET, POST, PUT, DELETE } = apigw.HttpMethod;
    // 作成者 (W-SSO のトークンが必要。グループは Lambda で確認する)
    api.addRoutes({ path: '/trips', methods: [GET, POST], integration });
    api.addRoutes({ path: '/trips/{tripId}', methods: [DELETE], integration });
    api.addRoutes({ path: '/trips/{tripId}/link', methods: [POST], integration });
    // メンバー (ログインなし。招待リンクのトークンを Lambda で確認する)
    const open = { integration, authorizer: new apigw.HttpNoneAuthorizer() };
    api.addRoutes({ path: '/trip', methods: [GET], ...open });
    api.addRoutes({ path: '/members', methods: [POST], ...open });
    api.addRoutes({ path: '/members/{id}', methods: [PUT, DELETE], ...open });
    api.addRoutes({ path: '/pins/{id}', methods: [PUT, DELETE], ...open });
    api.addRoutes({ path: '/expenses/{id}', methods: [PUT, DELETE], ...open });
    api.addRoutes({ path: '/transfers', methods: [POST], ...open });
    api.addRoutes({ path: '/transfers/{id}', methods: [DELETE], ...open });

    const stage = api.defaultStage?.node.defaultChild as apigw.CfnStage;
    // ログインなしで呼べる API があるので、いたずらで料金が増えないように回数を絞る
    stage.defaultRouteSettings = { throttlingBurstLimit: 20, throttlingRateLimit: 10 };
    const accessLogs = new logs.LogGroup(this, 'AccessLogs', {
      logGroupName: `/wakalabo/access/${APP_ID}`,
      retention: logs.RetentionDays.THREE_MONTHS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    stage.accessLogSettings = { destinationArn: accessLogs.logGroupArn, format: ACCESS_LOG_FORMAT };

    // ---------- 画面のデプロイ ----------
    new s3deploy.BucketDeployment(this, 'DeployWeb', {
      sources: [
        s3deploy.Source.asset(path.join(root, 'web/dist')),
        s3deploy.Source.jsonData('config.json', { apiUrl: api.apiEndpoint, ssoUrl, wssoClientId, region: this.region, logUrl }),
      ],
      destinationBucket: siteBucket,
      distribution,
      distributionPaths: ['/*'],
    });

    new cdk.CfnOutput(this, 'SiteUrl', { value: siteUrls[0]! });
    new cdk.CfnOutput(this, 'CloudFrontDomain', { value: distribution.distributionDomainName });
    new cdk.CfnOutput(this, 'TableName', { value: table.tableName });
  }
}
