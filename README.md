# Setup and Deploy a GraphQL-Based Serverless Architecture with RDS Integration

A production-oriented AWS DevOps implementation featuring a React Single Page Application (S3 + CloudFront with OAC), a private Apollo GraphQL server on AWS ECS Fargate, TypeScript AWS Lambda resolvers, Amazon RDS Proxy with Multi-AZ RDS PostgreSQL, AWS Secrets Manager, Amazon CloudWatch monitoring with SNS alerting, and an automated GitHub Actions CI/CD pipeline using OIDC and multi-layer rollbacks.

---

## 1. Project Overview

This solution implements a scalable, private-by-default GraphQL user directory on AWS:

- **Frontend:** A React application built with Vite and Apollo Client, hosted in a private Amazon S3 bucket and delivered globally over HTTPS via Amazon CloudFront.
- **API & GraphQL Gateway:** A private Apollo Server running inside Docker on AWS ECS Fargate (`backend/fargate-graphql/server.ts`), managing the GraphQL schema, routing operations, and publishing subscription events.
- **Serverless Business Logic:** Modular TypeScript AWS Lambda resolvers (`getUsers.ts` and `createUser.ts`) packaged with `esbuild` and deployed via AWS SAM (`infrastructure/template.yaml`).
- **Managed Database & Connection Pooling:** An encrypted, Multi-AZ Amazon RDS PostgreSQL instance inside isolated private subnets, fronted by Amazon RDS Proxy to pool and reuse connections safely under high Lambda concurrency.
- **Security, Observability & Automation:** Runtime credential injection from AWS Secrets Manager, least-privilege IAM roles, CloudWatch Logs and Alarms wired to Amazon SNS, and a zero-static-key GitHub Actions pipeline with automated rollbacks.

---

## 2. System Architecture & Request Flow

```mermaid
flowchart TB
    User["User Browser"] -->|"1. HTTPS Static Assets"| CF["Amazon CloudFront + OAC"]
    CF -->|"2. SigV4 Origin Access"| S3["Private S3 Bucket (FrontendBucket)"]
    User -->|"3. GraphQL Queries & Mutations"| Edge["API Gateway / Load Balancer"]

    subgraph VPC["Custom Amazon VPC (10.0.0.0/16)"]
        subgraph PrivateSubnets["Private Subnets: 10.0.1.0/24 & 10.0.2.0/24 (2 AZs)"]
            Edge -->|"4. Private VPC Traffic (Port 4000)"| Fargate["ECS Fargate: Apollo Server (server.ts)"]
            Fargate -->|"5a. lambda:InvokeFunction"| GetUsers["Lambda: getUsers (Node.js 20 / arm64)"]
            Fargate -->|"5b. lambda:InvokeFunction"| CreateUser["Lambda: createUser (Node.js 20 / arm64)"]

            GetUsers -->|"6. Fetch DB Credentials"| Secrets["AWS Secrets Manager (DBSecret)"]
            CreateUser -->|"6. Fetch DB Credentials"| Secrets

            GetUsers -->|"7. TLS Pooled TCP (Port 5432)"| Proxy["Amazon RDS Proxy (RDSProxy)"]
            CreateUser -->|"7. TLS Pooled TCP (Port 5432)"| Proxy
            Proxy -->|"8. Port 5432 (SG Restricted)"| RDS["Amazon RDS PostgreSQL 16.3 (Multi-AZ)"]
        end
    end

    Fargate -->|"Container Logs (/ecs/...)"| CW["Amazon CloudWatch Logs & Alarms"]
    GetUsers -->|"Logs, Errors & X-Ray"| CW
    CreateUser -->|"Logs, Errors & X-Ray"| CW
    RDS -->|"CPU Metrics"| CW
    CW -->|"Alarm Notifications"| SNS["Amazon SNS (OpsAlertTopic)"]
```

### End-to-End Code Flow

1. **Frontend Loading (`frontend/`):**
   - A user accesses the CloudFront distribution (`FrontendDistribution`), which enforces `ViewerProtocolPolicy: redirect-to-https`.
   - CloudFront retrieves compiled React assets from `FrontendBucket` using `CloudFrontOAC`. Unmatched client routes returning `403` from S3 are rewritten to `/index.html` (`200`) for React SPA routing.
2. **GraphQL Request Dispatch (`frontend/src/App.tsx` -> `apolloClient.ts`):**
   - `App.tsx` initializes `ApolloProvider` with `apolloClient` (configured via `VITE_GRAPHQL_API_URL`) and triggers `GetUsers` (`query { users { id name email } }`) or `CreateUser` (`mutation CreateUser($name: String!, $email: String!)`).
3. **Private GraphQL Orchestration (`backend/fargate-graphql/server.ts`):**
   - The Apollo Server container listens on port `4000` inside `PrivateSubnet1` and `PrivateSubnet2` (`AssignPublicIp: DISABLED`).
   - `Query.users` calls `invokeLambda(process.env.GET_USERS_LAMBDA_ARN!)`.
   - `Mutation.createUser` calls `invokeLambda(process.env.CREATE_USER_LAMBDA_ARN!, { arguments: args })` and publishes the created record to `pubsub.publish('USER_CREATED', { userCreated: newUser })` for `Subscription.userCreated`.
4. **Lambda Execution & Connection Pooling (`backend/lambdas/`):**
   - `getUsers.ts` runs `SELECT id, name, email, created_at FROM users ORDER BY id DESC LIMIT 50`.
   - `createUser.ts` validates/trims `name` and `email`, then runs a parameterized `INSERT INTO users (name, email) VALUES ($1, $2) RETURNING id, name, email, created_at`.
   - Both handlers call `getDbPool()` in `shared/db.ts`, which fetches `username` and `password` from `DB_SECRET_ARN` via `@aws-sdk/client-secrets-manager`, creates a `pg.Pool` (`max: 5`, `idleTimeoutMillis: 30000`, `ssl: { rejectUnauthorized: true }`) targeting `DB_PROXY_ENDPOINT:5432`, and caches the pool at module scope so warm invocations reuse connections.

---

## 3. Repository Structure

```text
aws-serverless-graphql-devops/
├── .github/
│   └── workflows/
│       └── deploy.yml              # CI/CD pipeline (OIDC auth, tests, ECR, SAM, S3/CF, rollback)
├── frontend/
│   ├── src/
│   │   ├── App.tsx                 # React UI for querying and creating users
│   │   ├── apolloClient.ts         # Apollo Client configured with VITE_GRAPHQL_API_URL
│   │   ├── main.tsx                # React DOM mount entrypoint
│   │   └── vite-env.d.ts           # Vite TypeScript client declarations
│   ├── index.html                  # Root HTML document
│   ├── vite.config.ts              # Vite bundler configuration
│   ├── tsconfig.json               # Frontend TypeScript configuration
│   ├── package.json                # Frontend dependencies and build scripts
│   └── package-lock.json           # Dependency lockfile for deterministic npm ci
├── backend/
│   ├── fargate-graphql/
│   │   ├── Dockerfile              # Multi-stage Node 20 Alpine non-root container build
│   │   ├── .dockerignore           # Excludes node_modules, dist, .env from Docker context
│   │   ├── server.ts               # Private Apollo Server invoking Lambda resolvers
│   │   ├── tsconfig.json           # Fargate server TypeScript configuration
│   │   ├── package.json            # Fargate dependencies and build script
│   │   └── package-lock.json       # Dependency lockfile for deterministic npm ci
│   └── lambdas/
│       ├── resolvers/
│       │   ├── getUsers.ts         # GraphQL Query resolver
│       │   └── createUser.ts       # GraphQL Mutation resolver with input validation
│       ├── shared/
│       │   └── db.ts               # Secrets Manager + RDS Proxy connection pool helper
│       ├── tests/
│       │   └── resolvers.test.ts   # Unit tests using Node.js built-in test runner
│       ├── tsconfig.json           # Lambda TypeScript configuration
│       ├── package.json            # Lambda dependencies and test script
│       └── package-lock.json       # Dependency lockfile for deterministic npm ci
├── infrastructure/
│   ├── template.yaml               # Master AWS SAM / CloudFormation IaC template
│   └── samconfig.toml              # SAM CLI default stack name, region, and capabilities
├── .gitignore
└── README.md
```

---

## 4. Implementation Breakdown by Deliverable

### A. Frontend Setup (`frontend/` & `infrastructure/template.yaml`)
- **Cost Optimization & Caching:** Static SPA files are hosted on Amazon S3 and served through `FrontendDistribution` using the AWS managed `CachingOptimized` cache policy (`658327ea-f89d-4fab-a63d-7e88639e58f6`).
- **Access Control & HTTPS:** `FrontendBucket` enables all four `PublicAccessBlockConfiguration` flags (`true`). `FrontendBucketPolicy` grants `s3:GetObject` exclusively to `cloudfront.amazonaws.com` when `AWS:SourceArn` matches the `FrontendDistribution` ARN (`CloudFrontOAC` using `sigv4`). CloudFront enforces HTTPS via `redirect-to-https`.

### B. Backend Setup with AWS Lambda (`backend/lambdas/` & `infrastructure/template.yaml`)
- **Runtime & Build:** Configured globally in `template.yaml` with `Runtime: nodejs20.x`, `Architectures: [arm64]` (Graviton2), `MemorySize: 512`, `Timeout: 15`, and `Tracing: Active`.
- **SAM Packaging:** Both `GetUsersFunction` and `CreateUserFunction` build directly from TypeScript using `BuildMethod: esbuild` (`Minify: true`, `Target: es2022`).

### C. Private GraphQL Server on ECS Fargate (`backend/fargate-graphql/` & `infrastructure/template.yaml`)
- **Container Hardening:** `Dockerfile` uses a two-stage `node:20-alpine` build—compiling TypeScript in the builder stage, installing production-only dependencies (`npm ci --omit=dev`) in the final image, and running as non-root `USER node` on port `4000`.
- **Private Deployment:** `FargateService` runs `DesiredCount: 2` across `PrivateSubnet1` and `PrivateSubnet2` with `AssignPublicIp: DISABLED`, `Cpu: '512'`, and `Memory: '1024'`.

### D. Database Setup & Security Best Practices (`infrastructure/template.yaml` & `backend/lambdas/shared/db.ts`)
- **Network Isolation:** `PostgresDB` (`postgres` `16.3`, `db.t4g.micro`, database `graphqldb`) is deployed inside `DBSubnetGroup` (`PrivateSubnet1`, `PrivateSubnet2`) with `PubliclyAccessible: false`, `MultiAZ: true`, and `StorageEncrypted: true`.
- **Security Group Least Privilege:** `DatabaseSecurityGroup` accepts TCP port `5432` strictly from `ComputeSecurityGroup` (Lambda & Fargate) and from `DatabaseSecurityGroup` itself (`DatabaseSecurityGroupSelfIngress` so `RDSProxy` can communicate with `PostgresDB`).
- **Connection Pooling & TLS:** `RDSProxy` enforces `RequireTLS: true` and authenticates to `PostgresDB` using `DBSecret` via `RDSProxyRole`. `db.ts` enforces `ssl: { rejectUnauthorized: true }`, uses parameterized SQL (`$1, $2`) to prevent SQL injection, and caps per-container connections at `max: 5`.

---

## 5. IAM Policies, Access Control & Environment Variables

### IAM Roles & Resource Policies (`infrastructure/template.yaml`)

| Principal / Resource | Permission Scope | Purpose |
| :--- | :--- | :--- |
| **GitHub Actions (`AWS_DEPLOY_ROLE_ARN`)** | OIDC federation (`id-token: write`) via `aws-actions/configure-aws-credentials@v4` | Issues short-lived AWS STS credentials during CI/CD with zero static AWS access keys. |
| **`FargateTaskExecutionRole`** | `AmazonECSTaskExecutionRolePolicy` | Allows ECS to pull images from ECR and write logs to CloudWatch Logs. |
| **`FargateTaskRole`** | `lambda:InvokeFunction` on `GetUsersFunction.Arn` and `CreateUserFunction.Arn`; `secretsmanager:GetSecretValue` on `DBSecret` | Least-privilege runtime role for the Apollo Server container. |
| **`GetUsersFunction` & `CreateUserFunction`** | `AWSSecretsManagerGetSecretValuePolicy` scoped to `DBSecret` | Allows Lambda resolvers to read only the database secret. |
| **`RDSProxyRole`** | `secretsmanager:GetSecretValue` on `DBSecret` | Allows RDS Proxy (`rds.amazonaws.com`) to authenticate to PostgreSQL on behalf of clients. |
| **`FrontendBucketPolicy`** | `s3:GetObject` for `cloudfront.amazonaws.com` conditioned on `AWS:SourceArn` | Ensures S3 objects can only be served through `FrontendDistribution`. |

### Environment Variables & Secrets Management
- **`DBSecret` (AWS Secrets Manager):** Automatically generates a 24-character password for `graphql_admin` (excluding `"@/\\`). RDS initializes `MasterUsername` and `MasterUserPassword` using CloudFormation dynamic references (`{{resolve:secretsmanager:...}}`).
- **Runtime Injection (SAM `Globals` & `GraphQLTaskDefinition`):**
  - Lambdas receive `DB_PROXY_ENDPOINT`, `DB_SECRET_ARN`, and `NODE_ENV`.
  - Fargate receives `GET_USERS_LAMBDA_ARN`, `CREATE_USER_LAMBDA_ARN`, `DB_PROXY_ENDPOINT`, and `DB_SECRET_ARN`.
- **Frontend Build Variable:** `VITE_GRAPHQL_API_URL` configures the GraphQL endpoint in `frontend/src/apolloClient.ts`.
- **CI/CD Variables:** `.github/workflows/deploy.yml` stores `AWS_REGION`, `STACK_NAME`, and `ECR_REPO`, while sensitive deployment identity is passed via GitHub Secret `AWS_DEPLOY_ROLE_ARN`.

---

## 6. Scaling Strategy

- **AWS Lambda:** Scales concurrency automatically per GraphQL query/mutation invocation across Availability Zones, while `RDSProxy` multiplexes connections so PostgreSQL connection limits are not exhausted.
- **ECS Fargate (`FargateScalableTarget` & `FargateCPUScalingPolicy`):**
  - Baseline capacity: `MinCapacity: 2` tasks across two subnets (`MaxCapacity: 10`).
  - Target Tracking Scaling on `ECSServiceAverageCPUUtilization` at `65.0%` (`ScaleOutCooldown: 60` seconds, `ScaleInCooldown: 300` seconds).
- **Amazon RDS PostgreSQL (`PostgresDB`):**
  - High availability via `MultiAZ: true` automatic failover.
  - Storage Auto Scaling from `AllocatedStorage: 20` GB up to `MaxAllocatedStorage: 100` GB. Read replicas can be added directly to the `DBSubnetGroup` if read traffic grows beyond single-primary capacity.

---

## 7. CI/CD Pipeline Steps & Configurations (`.github/workflows/deploy.yml`)

```mermaid
sequenceDiagram
    participant Dev as Developer (Push to main)
    participant GHA as GitHub Actions
    participant STS as AWS STS (OIDC)
    participant ECR as Amazon ECR
    participant SAM as AWS SAM / CloudFormation
    participant S3CF as S3 & CloudFront

    Dev->>GHA: Push commit to main
    GHA->>STS: Exchange id-token for AWS_DEPLOY_ROLE_ARN
    STS-->>GHA: Short-lived IAM credentials
    GHA->>GHA: Run Lambda tests & build Fargate/Frontend
    GHA->>ECR: Build & push Docker image (tag = github.sha)
    GHA->>SAM: sam build & sam deploy (FargateImageUri)
    GHA->>S3CF: aws s3 sync frontend/dist & create-invalidation /*
    alt Step Failure
        GHA->>SAM: aws cloudformation rollback-stack
    end
```

### Pipeline Stages
1. **Trigger & Permissions:** Runs on `push` to `main` with `id-token: write` and `contents: read`.
2. **AWS OIDC Authentication:** Configures temporary credentials using `aws-actions/configure-aws-credentials@v4` with `${{ secrets.AWS_DEPLOY_ROLE_ARN }}`.
3. **Test & Build Validation:**
   - `backend/lambdas`: `npm ci && npm test` (TypeScript compile + `node --test` unit tests).
   - `backend/fargate-graphql`: `npm ci && npm run build`.
   - `frontend`: `npm ci && npm run build`.
4. **Docker Image Push:** Logs into Amazon ECR (`aws-actions/amazon-ecr-login@v2`), builds `./backend/fargate-graphql`, and pushes `${ECR_REPO}:${{ github.sha }}`.
5. **Infrastructure & Backend Deployment:** Runs `sam build --template-file infrastructure/template.yaml` followed by `sam deploy --resolve-s3 --capabilities CAPABILITY_IAM --no-fail-on-empty-changeset --parameter-overrides FargateImageUri=$IMAGE_URI`.
6. **Frontend Deployment:** Reads `FrontendBucketName` and `DistributionId` from CloudFormation stack outputs, syncs `frontend/dist/` with `aws s3 sync --delete`, and invalidates CloudFront (`--paths "/*"`).
7. **Failure Rollback Hook:** Runs `aws cloudformation rollback-stack --stack-name $STACK_NAME || true` if any job step fails.

---

## 8. Monitoring, Alerts & Rollback Strategy

### CloudWatch Observability & SNS Alerting
- **Container & Function Logs:** ECS Fargate streams logs to `/ecs/${Environment}-graphql-server` (`RetentionInDays: 14`) with `containerInsights: enabled` on `ECSCluster`. Lambda functions stream logs to CloudWatch Logs and emit X-Ray traces (`Tracing: Active`).
- **CloudWatch Alarms (`OpsAlertTopic` SNS):**
  - `LambdaErrorAlarm`: Monitors `AWS/Lambda` `Errors` (`Sum >= 1` over `60` seconds, `EvaluationPeriods: 1`).
  - `RDSCPUAlarm`: Monitors `AWS/RDS` `CPUUtilization` for `PostgresDB` (`Average >= 80%` over two `300`-second periods).

### Three-Layer Automated Rollback Strategy
1. **CloudFormation Stack Rollback:** `sam deploy` automatically reverts failed resource changes to the last stable stack state, backed by the GitHub Actions `if: failure()` rollback step.
2. **Lambda Canary Rollback:** `GetUsersFunction` and `CreateUserFunction` use `DeploymentPreference: Type: Canary10Percent5Minutes` attached to `LambdaErrorAlarm`. If any error occurs while 10% of traffic hits the new version during the 5-minute window, AWS SAM automatically shifts 100% of traffic back to the prior alias version.
3. **ECS Deployment Circuit Breaker:** `FargateService` configures `DeploymentCircuitBreaker` (`Enable: true`, `Rollback: true`) to automatically halt unhealthy container rollouts and revert to the previous task definition.

---

## 9. How to Deploy & Test

### Prerequisites
- **Node.js 20+** and **npm**
- **Docker**
- **AWS CLI v2** and **AWS SAM CLI**
- **GitHub Secret:** Configure `AWS_DEPLOY_ROLE_ARN` with an IAM OIDC trust policy for your repository.

### 1. Local Build & Unit Tests
```bash
# Run Lambda resolver unit tests
cd backend/lambdas
npm ci
npm test

# Build Fargate Apollo server
cd ../fargate-graphql
npm ci
npm run build

# Build React frontend
cd ../../frontend
npm ci
npm run build
```

### 2. Local Preview
```bash
# Terminal 1: Start Apollo GraphQL server
cd backend/fargate-graphql
npm start

# Terminal 2: Start React dev server
cd frontend
VITE_GRAPHQL_API_URL="http://localhost:4000/" npm run dev
```

### 3. AWS Deployment
1. **Create ECR repository and push Fargate image:**
   ```bash
   aws ecr create-repository --repository-name prod-graphql-server --region us-east-1
   ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
   ECR_URI="$ACCOUNT_ID.dkr.ecr.us-east-1.amazonaws.com/prod-graphql-server:latest"

   aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin "$ACCOUNT_ID.dkr.ecr.us-east-1.amazonaws.com"
   docker build -t "$ECR_URI" ./backend/fargate-graphql
   docker push "$ECR_URI"
   ```
2. **Deploy the AWS SAM stack:**
   ```bash
   cd infrastructure
   sam build --template-file template.yaml
   sam deploy --guided --parameter-overrides FargateImageUri="$ECR_URI"
   ```
3. **Initialize the PostgreSQL schema** (via a bastion host or AWS SSM Session Manager inside the VPC):
   ```sql
   CREATE TABLE users (
     id SERIAL PRIMARY KEY,
     name VARCHAR(100) NOT NULL,
     email VARCHAR(150) UNIQUE NOT NULL,
     created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
   );
   ```
4. **Sync frontend assets and invalidate CloudFront:**
   ```bash
   cd ../frontend
   VITE_GRAPHQL_API_URL="https://<your-api-endpoint>/graphql" npm run build
   aws s3 sync dist/ "s3://<FrontendBucketName>" --delete
   aws cloudfront create-invalidation --distribution-id "<DistributionId>" --paths "/*"
   ```

### 4. End-to-End Verification Queries
```graphql
# Query users (verifies GraphQL -> GetUsersFunction -> RDS Proxy -> RDS PostgreSQL)
query {
  users {
    id
    name
    email
  }
}

# Create a user (verifies CreateUserFunction -> RDS Proxy -> RDS PostgreSQL + PubSub event)
mutation {
  createUser(name: "Ada Lovelace", email: "ada@example.com") {
    id
    name
    email
  }
}
```
