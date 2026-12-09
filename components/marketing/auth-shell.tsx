import Link from "next/link";
import { LogoMark } from "@/components/shell/logo";

// The frame of the pages people see before they're in the app (sign-in,
// sign-up, invitations, the self-hosted home): the home page's grid and logo
// (D29), with the page's own card in the middle.
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col bg-background bg-grid">
      <header className="mx-auto flex w-full max-w-[75rem] items-center px-6 py-4">
        <Link href="/" className="flex min-h-11 items-center gap-2.5 text-lg font-semibold tracking-tight text-foreground">
          <LogoMark className="size-7" />
          AllSight
        </Link>
      </header>
      <main className="flex flex-1 items-center justify-center px-4 pt-6 pb-16">{children}</main>
    </div>
  );
}
