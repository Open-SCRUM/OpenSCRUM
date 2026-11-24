import * as React from "react"
import { cn } from "cn"
import { ChevronDownIcon } from "lucide-react"
import { fieldClasses } from "@/components/ui/input"

type NativeSelectProps = Omit<React.ComponentProps<"select">, "size"> & {
  size?: "sm" | "default"
}

// The browser's own select, for its keyboard and touch behaviour, drawn like
// the text fields, at 14px so that it fits the narrow places pages give it.
// `sm` is 28px for a mouse; both are 40px on touch screens.
function NativeSelect({
  className,
  size = "default",
  ...props
}: NativeSelectProps) {
  return (
    <div
      className={cn(
        "group/native-select relative w-fit",
        className
      )}
      data-slot="native-select-wrapper"
      data-size={size}
    >
      <select
        data-slot="native-select"
        data-size={size}
        className={cn(
          fieldClasses,
          "h-8 appearance-none py-1 pr-8 text-sm data-[size=sm]:h-7 data-[size=sm]:pl-2 pointer-coarse:h-10 pointer-coarse:data-[size=sm]:h-10"
        )}
        {...props}
      />
      <ChevronDownIcon className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-fg-muted select-none" aria-hidden="true" data-slot="native-select-icon" />
    </div>
  )
}

function NativeSelectOption({
  className,
  ...props
}: React.ComponentProps<"option">) {
  return (
    <option
      data-slot="native-select-option"
      className={cn("bg-panel text-fg", className)}
      {...props}
    />
  )
}

function NativeSelectOptGroup({
  className,
  ...props
}: React.ComponentProps<"optgroup">) {
  return (
    <optgroup
      data-slot="native-select-optgroup"
      className={cn("bg-panel text-fg", className)}
      {...props}
    />
  )
}

export { NativeSelect, NativeSelectOptGroup, NativeSelectOption }
