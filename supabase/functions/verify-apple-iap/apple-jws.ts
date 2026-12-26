// Verifies a StoreKit 2 signed transaction (JWS).
//
// The x5c header must hold Apple's chain: leaf -> intermediate -> root. The
// leaf and intermediate are checked against the root certificate below, and
// the payload is only returned if the leaf's key signed it. These are the same
// checks as Apple's app-store-server-library with online checks off; that
// library doesn't run on Deno.

import "npm:reflect-metadata@0.2.2";
import * as x509 from "npm:@peculiar/x509@1.12.3";
import * as jose from "npm:jose@5.9.6";

// Apple Root CA - G3, from https://www.apple.com/certificateauthority/
// SHA-256: 63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179
export const APPLE_ROOT_CA_G3 = `
-----BEGIN CERTIFICATE-----
MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwSQXBwbGUgUm9v
dCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTETMBEGA1UE
CgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcNMTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2
WjBnMRswGQYDVQQDDBJBcHBsZSBSb290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmlj
YXRpb24gQXV0aG9yaXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqG
SM49AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtfTjjTuxxE
tX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517IDvYuVTZXpmkOlEKMaNC
MEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySrMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0P
AQH/BAQDAgEGMAoGCCqGSM49BAMDA2gAMGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3m
eoyhpmvOwgPUnPWTxnS4at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkL
F1vLUagM6BgD56KyKA==
-----END CERTIFICATE-----
`;

// Certificate extensions Apple puts on its App Store signing certificates.
const LEAF_OID = "1.2.840.113635.100.6.11.1";
const INTERMEDIATE_OID = "1.2.840.113635.100.6.2.1";

export async function verifyAppleJws(
  jws: string,
  trustedRoot: string = APPLE_ROOT_CA_G3,
): Promise<Record<string, unknown>> {
  const { alg, x5c } = jose.decodeProtectedHeader(jws);
  if (alg !== "ES256") throw new Error("Unexpected signature algorithm");
  if (!Array.isArray(x5c) || x5c.length !== 3) {
    throw new Error("Unexpected certificate chain");
  }

  const leaf = new x509.X509Certificate(x5c[0]);
  const intermediate = new x509.X509Certificate(x5c[1]);
  const root = new x509.X509Certificate(trustedRoot);

  const { payload: bytes } = await jose.compactVerify(
    jws,
    await leaf.publicKey.export({ name: "ECDSA", namedCurve: "P-256" }, ["verify"]),
    { algorithms: ["ES256"] },
  );
  const payload = JSON.parse(new TextDecoder().decode(bytes));

  // Like Apple's library, check dates at signing time, so a purchase signed by
  // a certificate that has since expired still counts.
  const signedAt = Number(payload.signedDate);
  if (!Number.isFinite(signedAt)) throw new Error("Missing signed date");
  await verifyChain(leaf, intermediate, root, new Date(signedAt));

  return payload;
}

export async function verifyChain(
  leaf: x509.X509Certificate,
  intermediate: x509.X509Certificate,
  root: x509.X509Certificate,
  date: Date,
): Promise<void> {
  const isCa = intermediate.getExtension(x509.BasicConstraintsExtension)?.ca === true;
  const trusted = isCa &&
    intermediate.issuer === root.subject &&
    leaf.issuer === intermediate.subject &&
    intermediate.getExtension(INTERMEDIATE_OID) !== null &&
    leaf.getExtension(LEAF_OID) !== null &&
    await intermediate.verify({ publicKey: root.publicKey, date }) &&
    await leaf.verify({ publicKey: intermediate.publicKey, date });
  if (!trusted) throw new Error("Certificate chain is not trusted");
}
