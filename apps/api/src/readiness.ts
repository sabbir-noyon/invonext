export type CheckStatus = "up" | "down";

export interface Readiness {
  status: "ready" | "unavailable";
  checks: {
    database: CheckStatus;
    redis: CheckStatus;
  };
}

type Probe = () => Promise<boolean>;

async function check(probe: Probe): Promise<CheckStatus> {
  try {
    return (await probe()) ? "up" : "down";
  } catch {
    return "down";
  }
}

export async function checkReadiness(
  database: Probe,
  redis: Probe,
): Promise<Readiness> {
  const [databaseStatus, redisStatus] = await Promise.all([
    check(database),
    check(redis),
  ]);
  return {
    status:
      databaseStatus === "up" && redisStatus === "up" ? "ready" : "unavailable",
    checks: { database: databaseStatus, redis: redisStatus },
  };
}
