import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { cn } from "@/lib/utils";

// One labelled form field on shadcn's Field: label, the control, a
// description that says why it matters, and the error that says what to do.
// The control carries aria-invalid / aria-describedby (useZodForm's bind).

export function FormField({
  id,
  label,
  description,
  error,
  optional,
  children,
  className,
}: {
  id: string;
  label: React.ReactNode;
  description?: React.ReactNode;
  error?: string;
  optional?: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Field data-invalid={error ? true : undefined} className={cn("gap-1.5", className)}>
      <FieldLabel htmlFor={id}>
        {label}
        {optional && <span className="font-normal text-muted-foreground">(optional)</span>}
      </FieldLabel>
      {children}
      {description && (
        <FieldDescription id={`${id}-description`} className="text-xs">
          {description}
        </FieldDescription>
      )}
      {error && (
        <FieldError id={`${id}-error`} className="text-xs">
          {error}
        </FieldError>
      )}
    </Field>
  );
}
