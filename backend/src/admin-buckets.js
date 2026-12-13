"use strict";

const aws4 = require("aws4");
const { HttpError, badRequest } = require("./errors");

async function bucketPage(query, credentials, transport = fetch) {
  const { bucket, cursor = "" } = query;
  if (!["chineasy-private","chineasy-public"].includes(bucket) || typeof cursor !== "string" || cursor.length > 3000)
    throw badRequest("invalid_bucket");
  if (!credentials?.accessKeyId || !credentials.secretAccessKey) throw new HttpError(503,"bucket_inventory_unconfigured");
  const params = new URLSearchParams({"list-type":"2","max-keys":"500","encoding-type":"url"});
  if (cursor) params.set("continuation-token",cursor);
  const host = "storage.yandexcloud.net";
  const request = aws4.sign({host,method:"GET",service:"s3",region:"ru-central1",path:"/" + bucket + "?" + params},credentials);
  const response = await transport("https://" + host + request.path,{headers:request.headers,redirect:"error",signal:AbortSignal.timeout(6000)});
  if (!response.ok) throw new HttpError(502,"bucket_inventory_failed");
  const xml = await response.text();
  if (!/<ListBucketResult\b/.test(xml)) throw new HttpError(502,"bucket_inventory_failed");
  const entries = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)];
  let bytes = 0;
  for (const [,entry] of entries) {
    const size = /<Size>(\d+)<\/Size>/.exec(entry);
    if (!size) throw new HttpError(502,"bucket_inventory_failed");
    bytes += Number(size[1]);
  }
  const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
  const token = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1];
  if (truncated && !token) throw new HttpError(502,"bucket_inventory_failed");
  // Object names stay on the server. Cursor is an opaque service continuation token.
  return { bytes,count:entries.length,next:truncated ? token.replaceAll("&amp;","&") : null,checked:new Date().toISOString() };
}
module.exports = { bucketPage };
