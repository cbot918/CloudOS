import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  CreateBucketCommand,
  HeadBucketCommand,
} from "@aws-sdk/client-s3";
import { Readable } from "stream";

let client: S3Client | null = null;

function getClient(): S3Client {
  if (!client) {
    client = new S3Client({
      endpoint: process.env.MINIO_ENDPOINT ?? "http://localhost:9000",
      region: "us-east-1",
      credentials: {
        accessKeyId: process.env.MINIO_ACCESS_KEY ?? "cloudos",
        secretAccessKey: process.env.MINIO_SECRET_KEY ?? "cloudos123",
      },
      forcePathStyle: true,
    });
  }
  return client;
}

const BUCKET = process.env.MINIO_BUCKET ?? "cloudos-artifacts";

async function ensureBucket(): Promise<void> {
  const c = getClient();
  try {
    await c.send(new HeadBucketCommand({ Bucket: BUCKET }));
  } catch {
    await c.send(new CreateBucketCommand({ Bucket: BUCKET }));
  }
}

let bucketReady = false;

export async function putObject(
  key: string,
  body: Buffer | string,
  contentType = "application/octet-stream"
): Promise<string> {
  if (!bucketReady) { await ensureBucket(); bucketReady = true; }
  await getClient().send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: key,
      Body: body,
      ContentType: contentType,
    })
  );
  return key;
}

export async function getObjectText(key: string): Promise<string> {
  const resp = await getClient().send(
    new GetObjectCommand({ Bucket: BUCKET, Key: key })
  );
  const stream = resp.Body as Readable;
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf-8");
}
