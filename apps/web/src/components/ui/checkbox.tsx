import * as React from "react"
import { cn } from "cn"
import { Checkbox as CheckboxPrimitive } from "radix-ui"
import { CheckIcon, MinusIcon } from "lucide-react"

// The look follows `aria-checked`, not `data-state`: a checkbox that opens a
// dialog (wrapped in a trigger with `asChild`) has its `data-state` replaced by
// the dialog's "open" or "closed", while `aria-checked` stays its own. The box
// is 16px, and the area that answers a tap reaches 40px on touch screens.
function Checkbox({
  className,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer group/checkbox relative flex size-4 shrink-0 items-center justify-center rounded-sm border border-fg-muted bg-field text-primary-foreground transition-colors duration-100 after:absolute after:-inset-x-3 after:-inset-y-2 hover:border-fg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:border-hairline disabled:bg-raised disabled:text-fg-muted disabled:aria-checked:border-hairline disabled:aria-checked:bg-raised disabled:aria-[checked=mixed]:border-hairline disabled:aria-[checked=mixed]:bg-raised aria-invalid:border-danger-text aria-checked:border-primary aria-checked:bg-primary aria-[checked=mixed]:border-primary aria-[checked=mixed]:bg-primary pointer-coarse:after:-inset-3",
        className
      )}
      {...props}
    >
      <CheckIcon
        aria-hidden
        strokeWidth={3}
        className="hidden size-3 group-aria-[checked=true]/checkbox:block"
      />
      <MinusIcon
        aria-hidden
        strokeWidth={3}
        className="hidden size-3 group-aria-[checked=mixed]/checkbox:block"
      />
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
