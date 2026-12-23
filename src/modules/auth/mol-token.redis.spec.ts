import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import { RedisService } from "../redis/redis.service";
import Redis from "ioredis";
import { MolTokenService } from "./mol-token.service";

const url = process.env.MOL_TEST_REDIS_URL;
(url ? describe : describe.skip)("MOL sessions on Redis", () => {
  it("only refreshes and revokes the matching token after a second login", async () => {
    const client = new Redis(url!, { maxRetriesPerRequest: 1 });
    const redis = {
      getClient: () => client,
      set: (key: string, value: string, ttl: number) =>
        client.set(key, value, "EX", ttl),
      get: (key: string) => client.get(key),
    } as unknown as RedisService;
    const service = new MolTokenService(
      new ConfigService({ MOL_TOKEN_ENCRYPTION_SECRET: randomUUID() }),
      redis,
    );
    const identity = {
      audience: "admin" as const,
      userId: randomUUID(),
      tokenVersion: 0,
    };
    const data = { ...identity, deviceId: "test" };
    const key = "mol:session:admin:" + identity.userId + ":test";
    try {
      const old = await service.issue(identity, data.deviceId);
      const current = await service.issue(identity, data.deviceId);
      expect(service.decryptMOLToken(current)).toEqual(data);
      await expect(service.refresh(data, old)).rejects.toThrow("not active");
      await service.revoke(data, old);
      await expect(service.authenticateMOLToken(current)).resolves.toEqual(
        data,
      );
      await service.refresh(data, current);
      await service.revoke(data, current);
      expect(await client.exists(key)).toBe(0);
    } finally {
      try {
        await client.del(key);
      } finally {
        client.disconnect();
      }
    }
  });
});
