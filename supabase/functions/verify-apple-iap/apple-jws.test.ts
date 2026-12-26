// Run: deno test supabase/functions/verify-apple-iap/

import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import * as x509 from "npm:@peculiar/x509@1.12.3";
import * as jose from "npm:jose@5.9.6";
import { APPLE_ROOT_CA_G3, verifyAppleJws, verifyChain } from "./apple-jws.ts";

const LEAF_OID = "1.2.840.113635.100.6.11.1";
const INTERMEDIATE_OID = "1.2.840.113635.100.6.2.1";
const NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;

const p256 = { name: "ECDSA", namedCurve: "P-256" };
const p384 = { name: "ECDSA", namedCurve: "P-384" };
const newKeys = (alg: EcKeyGenParams) =>
  crypto.subtle.generateKey(alg, true, ["sign", "verify"]) as Promise<CryptoKeyPair>;
const oid = (id: string) => new x509.Extension(id, false, new Uint8Array([5, 0]));

// Builds a chain shaped like Apple's, with its own root.
async function makeChain({ leafOid = LEAF_OID, leafEnds = NOW + DAY } = {}) {
  const signingAlgorithm = { name: "ECDSA", hash: "SHA-384" };
  const notBefore = new Date(NOW - 10 * DAY);
  const notAfter = new Date(NOW + 10 * DAY);
  const [rootKeys, midKeys, leafKeys] = await Promise.all([newKeys(p384), newKeys(p384), newKeys(p256)]);
  const ca = new x509.BasicConstraintsExtension(true, undefined, true);
  const root = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: "01", name: "CN=Test Root", notBefore, notAfter, signingAlgorithm,
    keys: rootKeys, extensions: [ca],
  });
  const mid = await x509.X509CertificateGenerator.create({
    serialNumber: "02", subject: "CN=Test Intermediate", issuer: root.subject, notBefore, notAfter,
    signingAlgorithm, publicKey: midKeys.publicKey, signingKey: rootKeys.privateKey,
    extensions: [ca, oid(INTERMEDIATE_OID)],
  });
  const leaf = await x509.X509CertificateGenerator.create({
    serialNumber: "03", subject: "CN=Test Leaf", issuer: mid.subject, notBefore,
    notAfter: new Date(leafEnds), signingAlgorithm, publicKey: leafKeys.publicKey,
    signingKey: midKeys.privateKey, extensions: [oid(leafOid)],
  });
  const x5c = [leaf, mid, root].map((c) => c.toString("base64"));
  return { x5c, root: x5c[2], key: leafKeys.privateKey };
}

const sign = (key: CryptoKey, x5c: string[], signedDate = NOW) =>
  new jose.CompactSign(new TextEncoder().encode(JSON.stringify({ productId: "pro", signedDate })))
    .setProtectedHeader({ alg: "ES256", x5c })
    .sign(key);

Deno.test("accepts a transaction signed by the trusted chain", async () => {
  const { x5c, root, key } = await makeChain();
  assertEquals((await verifyAppleJws(await sign(key, x5c), root)).productId, "pro");
});

Deno.test("accepts a transaction signed before the certificate expired", async () => {
  const { x5c, root, key } = await makeChain({ leafEnds: NOW - DAY });
  await verifyAppleJws(await sign(key, x5c, NOW - 2 * DAY), root);
  await assertRejects(async () => verifyAppleJws(await sign(key, x5c, NOW), root), Error, "not trusted");
});

Deno.test("rejects a chain from another root", async () => {
  const { x5c, key } = await makeChain();
  await assertRejects(async () => verifyAppleJws(await sign(key, x5c)), Error, "not trusted");
  const otherRoot = (await makeChain()).root;
  await assertRejects(async () => verifyAppleJws(await sign(key, x5c), otherRoot), Error, "not trusted");
});

Deno.test("rejects a certificate that isn't for App Store signing", async () => {
  const { x5c, root, key } = await makeChain({ leafOid: "1.2.3.4" });
  await assertRejects(async () => verifyAppleJws(await sign(key, x5c), root), Error, "not trusted");
});

Deno.test("rejects a changed payload, a wrong key and a short chain", async () => {
  const { x5c, root, key } = await makeChain();
  const [head, , signature] = (await sign(key, x5c)).split(".");
  const changed = jose.base64url.encode(JSON.stringify({ productId: "other", signedDate: NOW }));
  await assertRejects(() => verifyAppleJws([head, changed, signature].join("."), root));
  const { privateKey } = await newKeys(p256);
  await assertRejects(async () => verifyAppleJws(await sign(privateKey, x5c), root));
  await assertRejects(async () => verifyAppleJws(await sign(key, x5c.slice(0, 1)), root));
});

// Public certificates Apple signs App Store transactions with, from the tests
// of github.com/apple/app-store-server-library-node.
Deno.test("accepts Apple's own certificate chain", async () => {
  const leaf = new x509.X509Certificate(APPLE_LEAF);
  const intermediate = new x509.X509Certificate(APPLE_INTERMEDIATE);
  const root = new x509.X509Certificate(APPLE_ROOT_CA_G3);
  await verifyChain(leaf, intermediate, root, new Date("2025-11-01"));
  await assertRejects(() => verifyChain(leaf, intermediate, root, new Date("2030-01-01")), Error, "not trusted");
});

const APPLE_LEAF = `
-----BEGIN CERTIFICATE-----
MIIEMTCCA7agAwIBAgIQR8KHzdn554Z/UoradNx9tzAKBggqhkjOPQQDAzB1MUQwQgYDVQQDDDtB
cHBsZSBXb3JsZHdpZGUgRGV2ZWxvcGVyIFJlbGF0aW9ucyBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0
eTELMAkGA1UECwwCRzYxEzARBgNVBAoMCkFwcGxlIEluYy4xCzAJBgNVBAYTAlVTMB4XDTI1MDkx
OTE5NDQ1MVoXDTI3MTAxMzE3NDcyM1owgZIxQDA+BgNVBAMMN1Byb2QgRUNDIE1hYyBBcHAgU3Rv
cmUgYW5kIGlUdW5lcyBTdG9yZSBSZWNlaXB0IFNpZ25pbmcxLDAqBgNVBAsMI0FwcGxlIFdvcmxk
d2lkZSBEZXZlbG9wZXIgUmVsYXRpb25zMRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJV
UzBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABNnVvhcv7iT+7Ex5tBMBgrQspHzIsXRi0Yxfek7l
v8wEmj/bHiWtNwJqc2BoHzsQiEjP7KFIIKg4Y8y0/nynuAmjggIIMIICBDAMBgNVHRMBAf8EAjAA
MB8GA1UdIwQYMBaAFD8vlCNR01DJmig97bB85c+lkGKZMHAGCCsGAQUFBwEBBGQwYjAtBggrBgEF
BQcwAoYhaHR0cDovL2NlcnRzLmFwcGxlLmNvbS93d2RyZzYuZGVyMDEGCCsGAQUFBzABhiVodHRw
Oi8vb2NzcC5hcHBsZS5jb20vb2NzcDAzLXd3ZHJnNjAyMIIBHgYDVR0gBIIBFTCCAREwggENBgoq
hkiG92NkBQYBMIH+MIHDBggrBgEFBQcCAjCBtgyBs1JlbGlhbmNlIG9uIHRoaXMgY2VydGlmaWNh
dGUgYnkgYW55IHBhcnR5IGFzc3VtZXMgYWNjZXB0YW5jZSBvZiB0aGUgdGhlbiBhcHBsaWNhYmxl
IHN0YW5kYXJkIHRlcm1zIGFuZCBjb25kaXRpb25zIG9mIHVzZSwgY2VydGlmaWNhdGUgcG9saWN5
IGFuZCBjZXJ0aWZpY2F0aW9uIHByYWN0aWNlIHN0YXRlbWVudHMuMDYGCCsGAQUFBwIBFipodHRw
Oi8vd3d3LmFwcGxlLmNvbS9jZXJ0aWZpY2F0ZWF1dGhvcml0eS8wHQYDVR0OBBYEFIFioG4wMMVA
1ku9zJmGNPAVn3eqMA4GA1UdDwEB/wQEAwIHgDAQBgoqhkiG92NkBgsBBAIFADAKBggqhkjOPQQD
AwNpADBmAjEA+qXnREC7hXIWVLsLxznjRpIzPf7VHz9V/CTm8+LJlrQepnmcPvGLNcX6XPnlcgLA
AjEA5IjNZKgg5pQ79knF4IbTXdKv8vutIDMXDmjPVT3dGvFtsGRwXOywR2kZCdSrfeot
-----END CERTIFICATE-----
`;

const APPLE_INTERMEDIATE = `
-----BEGIN CERTIFICATE-----
MIIDFjCCApygAwIBAgIUIsGhRwp0c2nvU4YSycafPTjzbNcwCgYIKoZIzj0EAwMwZzEbMBkGA1UE
AwwSQXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9uIEF1dGhv
cml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcNMjEwMzE3MjAzNzEwWhcN
MzYwMzE5MDAwMDAwWjB1MUQwQgYDVQQDDDtBcHBsZSBXb3JsZHdpZGUgRGV2ZWxvcGVyIFJlbGF0
aW9ucyBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTELMAkGA1UECwwCRzYxEzARBgNVBAoMCkFwcGxl
IEluYy4xCzAJBgNVBAYTAlVTMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAEbsQKC94PrlWmZXnXgtxz
dVJL8T0SGYngDRGpngn3N6PT8JMEb7FDi4bBmPhCnZ3/sq6PF/cGcKXWsL5vOteRhyJ45x3ASP7c
OB+aao90fcpxSv/EZFbniAbNgZGhIhpIo4H6MIH3MBIGA1UdEwEB/wQIMAYBAf8CAQAwHwYDVR0j
BBgwFoAUu7DeoVgziJqkipnevr3rr9rLJKswRgYIKwYBBQUHAQEEOjA4MDYGCCsGAQUFBzABhipo
dHRwOi8vb2NzcC5hcHBsZS5jb20vb2NzcDAzLWFwcGxlcm9vdGNhZzMwNwYDVR0fBDAwLjAsoCqg
KIYmaHR0cDovL2NybC5hcHBsZS5jb20vYXBwbGVyb290Y2FnMy5jcmwwHQYDVR0OBBYEFD8vlCNR
01DJmig97bB85c+lkGKZMA4GA1UdDwEB/wQEAwIBBjAQBgoqhkiG92NkBgIBBAIFADAKBggqhkjO
PQQDAwNoADBlAjBAXhSq5IyKogMCPtw490BaB677CaEGJXufQB/EqZGd6CSjiCtOnuMTbXVXmxxc
xfkCMQDTSPxarZXvNrkxU3TkUMI33yzvFVVRT4wxWJC994OsdcZ4+RGNsYDyR5gmdr0nDGg=
-----END CERTIFICATE-----
`;
