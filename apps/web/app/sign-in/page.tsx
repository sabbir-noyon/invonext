"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import {
  ApiError,
  messageFor,
  notifySessionChange,
  requestJson,
  type Session,
} from "../portal-api";
import { AppearanceControl } from "../theme";

export default function SignInPage() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    const form = event.currentTarget;
    const values = new FormData(form);
    const email = String(values.get("email") ?? "").trim();
    const password = String(values.get("password") ?? "");

    if (
      !email ||
      !password ||
      new TextEncoder().encode(password).length > 512
    ) {
      setProblem("Enter a valid email address and password.");
      return;
    }

    setPending(true);
    setProblem(undefined);
    try {
      await requestJson<Session>("/auth/sign-in", {
        mutation: { method: "POST", body: { email, password } },
      });
      form.reset();
      notifySessionChange();
      router.replace("/app");
    } catch (error) {
      setProblem(
        error instanceof ApiError && error.status === 401
          ? "The email address or password is incorrect."
          : messageFor(error),
      );
      setPending(false);
    }
  }

  return (
    <main className="signin-panel workspace-panel">
      <div className="signin-heading">
        <Link href="/" className="signin-brand">
          <span className="package-mark" aria-hidden="true" />
          InvoNext
        </Link>
        <AppearanceControl />
      </div>
      <h1>Sign in</h1>
      <form className="portal-form" method="post" onSubmit={submit}>
        <label>
          Email
          <input
            name="email"
            type="email"
            autoComplete="username"
            maxLength={254}
            required
          />
        </label>
        <label>
          Password
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            maxLength={512}
            required
          />
        </label>
        <div role="alert">{problem}</div>
        <button type="submit" className="primary-action" disabled={pending}>
          {pending ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </main>
  );
}
