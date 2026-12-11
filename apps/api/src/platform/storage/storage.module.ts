import { Global, Module } from '@nestjs/common';
import { ENV, Env } from '../config/env';
import { FileStorage, LocalDiskDriver, S3Driver } from './storage';

export const createFileStorage = (env: Env): FileStorage => {
  const driver =
    env.STORAGE_DRIVER === 's3'
      ? new S3Driver(env.S3_BUCKET!, {
          endpoint: env.S3_ENDPOINT,
          region: env.S3_REGION,
          accessKeyId: env.S3_ACCESS_KEY_ID!,
          secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
          forcePathStyle: env.S3_FORCE_PATH_STYLE,
        })
      : new LocalDiskDriver(env.STORAGE_DIR);
  return new FileStorage(driver, Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64'));
};

/** File storage for documents (Phase 07). The driver is configuration (STORAGE_DRIVER). */
@Global()
@Module({
  providers: [{ provide: FileStorage, inject: [ENV], useFactory: createFileStorage }],
  exports: [FileStorage],
})
export class StorageModule {}
