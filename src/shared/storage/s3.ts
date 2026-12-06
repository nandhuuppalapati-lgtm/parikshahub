import { CreateBucketCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { config } from '../config';
import { logger } from '../logger';

// Files (admit card PDFs, answer sheet images) live in object storage, never in the database.
export interface FileStorage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
}

export class S3Storage implements FileStorage {
  private readonly client = new S3Client({
    endpoint: config.s3.endpoint,
    region: 'us-east-1',
    forcePathStyle: true, // S3-compatible local stores use /bucket/key paths
    credentials: { accessKeyId: config.s3.accessKey, secretAccessKey: config.s3.secretKey },
  });

  constructor(private readonly bucket = config.s3.bucket) {}

  /** Create the bucket if it doesn't exist; the store may still be starting, so retry. */
  async init(): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
        return;
      } catch (err: any) {
        if (err?.$metadata?.httpStatusCode === 404) {
          await this.client.send(new CreateBucketCommand({ Bucket: this.bucket })).catch(() => undefined);
          continue; // check again (another service may have created it at the same moment)
        }
        if (attempt >= 30) throw err;
        logger.warn('object store not ready, retrying', { attempt });
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }));
  }

  async get(key: string): Promise<Buffer | null> {
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return res.Body ? Buffer.from(await res.Body.transformToByteArray()) : null;
    } catch (err: any) {
      if (err?.$metadata?.httpStatusCode === 404 || err?.name === 'NoSuchKey') return null;
      throw err;
    }
  }
}
