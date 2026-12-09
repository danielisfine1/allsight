import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/empty-state";

// Where navigation leads before a section exists: says what will be here and
// offers a way back, instead of a 404.

export function ComingSoon({
  title,
  description,
  back,
  children,
}: {
  title: string;
  description: string;
  back?: { label: string; href: string };
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-6 px-4 py-16">
      <EmptyState
        variant="blank"
        title={`${title} is coming soon`}
        actions={
          back && (
            <Link href={back.href} className={buttonVariants({ variant: "outline", size: "sm" })}>
              {back.label}
            </Link>
          )
        }
      >
        {description}
      </EmptyState>
      {children}
    </div>
  );
}
