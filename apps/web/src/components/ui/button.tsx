import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Slot } from "radix-ui"

// OpenSCRUM's buttons. Heights sit on the 4px grid (24, 28, 32 and 40px), and
// `pointer-coarse:*` keeps every one at least 40px on touch screens, whatever
// its size for a mouse. Only `default` is filled with the organisation's
// accent: it is for the one primary action in view.
//
// A disabled button is not a dimmed one, which reads as broken: it goes flat,
// with muted text that stays legible, and the filled and outlined ones a raised
// fill in a hairline frame, never the accent. Only the `disabled` attribute
// does this. A button that is busy (`loading`) keeps its look under the
// spinner, and one marked `aria-disabled` that only ignores taps for a moment
// keeps its full strength.
const inert = "disabled:not-aria-busy:border-hairline disabled:not-aria-busy:bg-raised"

const buttonVariants = cva(
  "group/button relative inline-flex shrink-0 items-center justify-center rounded-md border border-transparent text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color] duration-100 select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:not-aria-busy:text-fg-muted aria-busy:cursor-progress aria-invalid:border-danger-text [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 pointer-coarse:min-h-10 pointer-coarse:min-w-10",
  {
    variants: {
      variant: {
        default:
          `bg-primary text-primary-foreground hover:bg-primary-hover aria-expanded:bg-primary-hover ${inert}`,
        outline: `border-hairline text-fg hover:bg-raised aria-expanded:bg-raised ${inert}`,
        secondary: `bg-raised text-fg hover:bg-hairline aria-expanded:bg-hairline ${inert}`,
        ghost:
          "text-fg-secondary hover:bg-raised hover:text-fg aria-expanded:bg-raised aria-expanded:text-fg",
        destructive:
          `bg-danger-soft text-danger-text hover:bg-danger hover:text-on-fill aria-expanded:bg-danger aria-expanded:text-on-fill ${inert}`,
        // The final step of deleting or removing something, in a confirmation.
        danger: `bg-danger text-on-fill hover:bg-danger-hover ${inert}`,
        link: "h-auto! px-0! text-brand-text underline-offset-4 hover:underline",
      },
      size: {
        default:
          "h-8 gap-1.5 px-3 has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5",
        xs: "h-6 gap-1 rounded-sm px-2 text-xs has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-10 gap-2 px-4 has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3",
        icon: "size-8",
        "icon-xs": "size-6 rounded-sm [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-7",
        "icon-lg": "size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

/** A small spinner for a button whose action is under way. */
function Spinner({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden
      className={cn("animate-spin", className)}
    >
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <path d="M14 8a6 6 0 0 0-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  loading = false,
  disabled,
  children,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
    /**
     * The action is under way: the button cannot be pressed again, says so to
     * screen readers, and shows a spinner over its label, keeping its width.
     */
    loading?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading && !asChild ? (
        <>
          <span className="invisible contents">{children}</span>
          <span className="absolute inset-0 grid place-items-center">
            <Spinner className="size-4" />
          </span>
        </>
      ) : (
        children
      )}
    </Comp>
  )
}

export { Button, buttonVariants }
