import * as React from "react"
import { cn } from "cn"

// Text fields share one recipe (see `fieldClasses`): 32px high, or 40px on
// touch screens, on the field colour with a hairline border.
// A disabled one goes flat like a disabled button: raised fill, muted text,
// never dimmed.
// 16px text on phones stops the browser zooming in when the field is focused.
const fieldClasses =
  "w-full min-w-0 rounded-md border border-field-edge bg-field px-2.5 text-base text-fg transition-colors duration-100 placeholder:text-fg-muted focus-visible:border-ring focus-visible:outline-1 focus-visible:outline-offset-0 focus-visible:outline-ring disabled:pointer-events-none disabled:cursor-not-allowed disabled:border-hairline disabled:bg-raised disabled:text-fg-muted aria-invalid:border-danger-text aria-invalid:outline-danger-text md:text-sm"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        fieldClasses,
        "h-8 py-1 file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-fg pointer-coarse:h-10",
        className
      )}
      {...props}
    />
  )
}

export { Input, fieldClasses }
