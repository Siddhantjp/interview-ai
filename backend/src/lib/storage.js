'use strict';

/**
 * File storage abstraction: S3-compatible (MinIO locally, S3 in production) or
 * local disk (development fallback). Callers deal in opaque string keys.
 *
 *   put(key, buffer, contentType) → void
 *   get(key)                      → Buffer
 *   remove(key)                   → void
 */

const fs = require('fs/promises');
const path = require('path');
const config = require('../config/env');

const LOCAL_ROOT = path.resolve(config.storage.localDir);

function safeLocalPath(key) {
  const full = path.resolve(LOCAL_ROOT, key);
  // Guard against path traversal via crafted keys.
  if (!full.startsWith(LOCAL_ROOT + path.sep)) throw new Error(`Invalid storage key: ${key}`);
  return full;
}

const localDriver = {
  async put(key, buffer) {
    const full = safeLocalPath(key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, buffer);
  },
  async get(key) {
    return fs.readFile(safeLocalPath(key));
  },
  async remove(key) {
    await fs.unlink(safeLocalPath(key)).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
  },
};

function createS3Driver() {
  const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
  const c = config.storage.s3;
  const client = new S3Client({
    region: c.region,
    endpoint: c.endpoint,
    forcePathStyle: c.forcePathStyle,
    credentials: c.accessKeyId ? { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey } : undefined,
  });
  return {
    async put(key, buffer, contentType = 'application/octet-stream') {
      await client.send(new PutObjectCommand({ Bucket: c.bucket, Key: key, Body: buffer, ContentType: contentType }));
    },
    async get(key) {
      const res = await client.send(new GetObjectCommand({ Bucket: c.bucket, Key: key }));
      return Buffer.from(await res.Body.transformToByteArray());
    },
    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket: c.bucket, Key: key }));
    },
  };
}

let driver;
function storage() {
  if (!driver) driver = config.storage.driver === 's3' ? createS3Driver() : localDriver;
  return driver;
}

module.exports = {
  put: (...a) => storage().put(...a),
  get: (...a) => storage().get(...a),
  remove: (...a) => storage().remove(...a),
  _localDriver: localDriver,
};
