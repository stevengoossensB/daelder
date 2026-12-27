"use client"

import * as React from "react"
import { cn } from "cn"
import { CONTROL } from "./control"
import { useEarlyInput } from "./early-input"

function Textarea({ className, ref, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      ref={useEarlyInput(ref, props)}
      data-slot="textarea"
      className={cn(
        CONTROL,
        "flex field-sizing-content min-h-16 resize-none py-2 in-data-[slot=field]:pt-1 in-data-[slot=field]:pb-2",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
