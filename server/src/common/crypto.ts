import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const prefix = "scrypt$v1$16384$8$1";
const derive = (plain: string, salt: string) =>
  new Promise<Buffer>((resolve, reject) => {
    scrypt(plain, salt, 32, { N: 16384, r: 8, p: 1 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });

export const hashPassword = async (plain: string): Promise<string> => {
  const salt = randomBytes(16).toString("base64url");
  const key = await derive(plain, salt);
  return [prefix, salt, key.toString("base64url")].join("$");
};

export const verifyPassword = async (plain: string, hashed: string): Promise<boolean> => {
  if (!hashed.startsWith(prefix + "$")) return false;
  const [salt, encoded, extra] = hashed.slice(prefix.length + 1).split("$");
  if (extra !== undefined || salt.length !== 22 || encoded?.length !== 43) return false;
  const expected = Buffer.from(encoded, "base64url");
  if (
    expected.length !== 32 ||
    expected.toString("base64url") !== encoded ||
    Buffer.from(salt, "base64url").toString("base64url") !== salt
  )
    return false;
  return timingSafeEqual(await derive(plain, salt), expected);
};

export const generateSessionId = (): string => randomBytes(32).toString("hex");
