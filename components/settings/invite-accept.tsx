"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/forms/form-field";
import { acceptInvite, signUpAndAccept } from "@/app/actions/admin";

// Accepting an invitation (uiux 04 A3): the signed-in, invited account joins
// with one click; someone new creates their account here, with the
// invitation's email, and joins in the same step.

export function AcceptButton({ token }: { token: string }) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="lg"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await acceptInvite(token);
          if (result && !result.ok) toast.error(result.error);
        })
      }
    >
      {pending ? "Joining…" : "Accept the invitation"}
    </Button>
  );
}

export function SignUpAndAccept({ token, email }: { token: string; email: string }) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          const result = await signUpAndAccept(token, { name, password });
          if (result && !result.ok) {
            setErrors(result.fields ?? {});
            if (!result.fields) toast.error(result.error);
          }
        });
      }}
      noValidate
      className="flex flex-col gap-4"
    >
      <FormField id="email" label="Email" description="The address the invitation was sent to.">
        <Input id="email" value={email} readOnly autoComplete="email" />
      </FormField>
      <FormField id="name" label="Your name" error={errors.name}>
        <Input id="name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required aria-invalid={errors.name ? true : undefined} />
      </FormField>
      <FormField id="password" label="Password" error={errors.password} description="At least 8 characters.">
        <Input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={8} maxLength={128} required aria-invalid={errors.password ? true : undefined} />
      </FormField>
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Creating your account…" : "Create account and join"}
      </Button>
    </form>
  );
}
