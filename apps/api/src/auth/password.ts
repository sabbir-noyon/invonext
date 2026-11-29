import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const saltBytes = 16;
const keyBytes = 64;
const options = { N: 32_768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const encoding = "scrypt$32768$8$3";
const storedFormat = /^scrypt\$32768\$8\$3\$([a-f0-9]{32})\$([a-f0-9]{128})$/;
const dummySalt = randomBytes(saltBytes);
const dummyKey = randomBytes(keyBytes);

export function isPasswordInput(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    Buffer.byteLength(value) <= 512
  );
}

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyBytes, options, (error, key) => {
      if (error) {
        reject(error);
      } else {
        resolve(key);
      }
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  if (!isPasswordInput(password)) {
    throw new Error("Password must contain between 1 and 512 UTF-8 bytes.");
  }
  const salt = randomBytes(saltBytes);
  const key = await derive(password, salt);
  return `${encoding}$${salt.toString("hex")}$${key.toString("hex")}`;
}

export async function verifyPassword(
  password: string,
  encoded: string | undefined,
): Promise<boolean> {
  const parsed = encoded === undefined ? null : storedFormat.exec(encoded);
  const salt = parsed ? Buffer.from(parsed[1], "hex") : dummySalt;
  const stored = parsed ? Buffer.from(parsed[2], "hex") : dummyKey;
  const computed = await derive(password, salt);
  const matches = timingSafeEqual(computed, stored);
  return parsed !== null && matches;
}
