"use client"

import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"
import { cn } from "cn"
import { CONTROL } from "./control"
import { useEarlyInput } from "./early-input"

function Input({ className, type, ref, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      ref={useEarlyInput(ref, props)}
      type={type}
      data-slot="input"
      className={cn(
        CONTROL,
        "h-10.5 file:mr-3 file:inline-flex file:h-full file:border-0 file:bg-transparent file:text-sm file:font-semibold file:text-foreground in-data-[slot=field]:h-8.5 in-data-[slot=field]:pb-1.5",
        className
      )}
      {...props}
    />
  )
}

export { Input }
