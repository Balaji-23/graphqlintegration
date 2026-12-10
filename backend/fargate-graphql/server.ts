import { ApolloServer } from '@apollo/server';
import { startStandaloneServer } from '@apollo/server/standalone';
import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';
import { PubSub } from 'graphql-subscriptions';

const lambda = new LambdaClient({});
const pubsub = new PubSub();

const typeDefs = `#graphql
  type User {
    id: ID!
    name: String!
    email: String!
    created_at: String
  }
  type Query {
    users: [User!]!
  }
  type Mutation {
    createUser(name: String!, email: String!): User!
  }
  type Subscription {
    userCreated: User!
  }
`;

async function invokeLambda(functionArn: string, payload: unknown = {}) {
  if (!functionArn) {
    throw new Error('Missing target Lambda function ARN in environment configuration.');
  }

  const command = new InvokeCommand({
    FunctionName: functionArn,
    Payload: Buffer.from(JSON.stringify(payload)),
  });
  const response = await lambda.send(command);
  const result = JSON.parse(Buffer.from(response.Payload!).toString());
  if (response.FunctionError) {
    throw new Error(`Lambda Resolver Error: ${JSON.stringify(result)}`);
  }
  return result;
}

const resolvers = {
  Query: {
    users: () => invokeLambda(process.env.GET_USERS_LAMBDA_ARN!),
  },
  Mutation: {
    createUser: async (_: unknown, args: { name: string; email: string }) => {
      const newUser = await invokeLambda(process.env.CREATE_USER_LAMBDA_ARN!, { arguments: args });
      await pubsub.publish('USER_CREATED', { userCreated: newUser });
      return newUser;
    },
  },
  Subscription: {
    userCreated: {
      subscribe: () => pubsub.asyncIterableIterator(['USER_CREATED']),
    },
  },
};

async function start() {
  const server = new ApolloServer({ typeDefs, resolvers });
  const port = Number(process.env.PORT || 4000);
  const { url } = await startStandaloneServer(server, { listen: { port } });
  console.log(`Private GraphQL Server ready at ${url}`);
}

start();
