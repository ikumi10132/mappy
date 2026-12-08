import * as cdk from 'aws-cdk-lib';
import { APP_ID, REGION } from '../../shared/types.js';
import { MappyStack } from '../lib/mappy-stack.js';

const app = new cdk.App();

// CloudShell からデプロイする (README 参照)
const stack = new MappyStack(app, 'Mappy', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    // CloudShell の既定のリージョンに関係なく、プロジェクトのリージョンに作る
    region: REGION,
  },
  // 独自ドメインと、その証明書 (us-east-1 の ACM)。cdk.json の context に書く
  domainName: app.node.tryGetContext('domainName') || undefined,
  certificateArn: app.node.tryGetContext('certificateArn') || undefined,
  // 家計簿 (kakeibo) と連携する。やめるときは cdk.json の "kakeibo": false
  kakeibo: [true, 'true'].includes(app.node.tryGetContext('kakeibo')),
  extraOrigins: app.node.tryGetContext('extraOrigins') ?? [],
});

// アプリごとの利用料を出すための目印
cdk.Tags.of(stack).add('app', APP_ID);
