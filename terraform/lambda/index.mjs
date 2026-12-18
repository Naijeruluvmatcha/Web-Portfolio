import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";

const client = new DynamoDBClient({});
const docClient = DynamoDBDocumentClient.from(client);
const KEY = { id: "visitor_count" };

const reply = (count) => ({
  statusCode: 200,
  headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json", "Cache-Control": "no-store" },
  body: JSON.stringify({ count }),
});

// GET /count?add=1 adds one visitor (a browser's first visit), GET /count only reads.
export const handler = async (event) => {
  const add = event?.queryStringParameters?.add === "1";

  if (!add) {
    const got = await docClient.send(new GetCommand({ TableName: process.env.TABLE_NAME, Key: KEY }));
    return reply(got.Item?.count ?? 0);
  }

  const result = await docClient.send(new UpdateCommand({
    TableName: process.env.TABLE_NAME,
    Key: KEY,
    UpdateExpression: "SET #count = if_not_exists(#count, :start) + :inc",
    ExpressionAttributeNames: { "#count": "count" },
    ExpressionAttributeValues: { ":inc": 1, ":start": 0 },
    ReturnValues: "UPDATED_NEW",
  }));
  return reply(result.Attributes.count);
};
