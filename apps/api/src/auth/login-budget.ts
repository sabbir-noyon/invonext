import { HttpException, HttpStatus, Injectable } from "@nestjs/common";

const windowMs = 60_000;
const maxConcurrent = 2;
const maxPerWindow = 120;
const maxSourcePerWindow = 40;
const maxAccountPerSource = 8;

@Injectable()
export class LoginBudget {
  private readonly perSource = new Map<string, number>();
  private readonly perAccount = new Map<string, number>();
  private active = 0;
  private attempts = 0;
  private resetAt = 0;

  async run<T>(
    source: string,
    email: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const now = performance.now();
    if (now >= this.resetAt) {
      this.perSource.clear();
      this.perAccount.clear();
      this.attempts = 0;
      this.resetAt = now + windowMs;
    }

    const account = `${source}\0${email}`;
    const sourceAttempts = this.perSource.get(source) ?? 0;
    const accountAttempts = this.perAccount.get(account) ?? 0;
    if (
      this.active >= maxConcurrent ||
      this.attempts >= maxPerWindow ||
      sourceAttempts >= maxSourcePerWindow ||
      accountAttempts >= maxAccountPerSource
    ) {
      throw new HttpException(
        "Sign-in temporarily unavailable.",
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    this.attempts += 1;
    this.active += 1;
    this.perSource.set(source, sourceAttempts + 1);
    this.perAccount.set(account, accountAttempts + 1);
    try {
      return await operation();
    } finally {
      this.active -= 1;
    }
  }
}
