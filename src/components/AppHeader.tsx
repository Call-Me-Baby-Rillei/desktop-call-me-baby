import { AudioLines } from "lucide-react";

export function AppHeader() {
  return (
    <header className="w-full shrink-0 border-b border-border/50 bg-background/80 backdrop-blur-md">
      <div className="flex h-12 w-full items-center justify-between gap-3 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden="true"
            className="grid size-7 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground shadow-[inset_0_1px_0_rgb(255_255_255_/_0.22)]"
          >
            <AudioLines className="size-4" strokeWidth={2.25} />
          </span>
          <span className="truncate text-sm font-semibold tracking-[-0.015em]">
            Call Me Baby
          </span>
        </div>
      </div>
      <div aria-hidden="true" className="relative h-px w-full bg-border/70">
        <span className="absolute inset-y-0 left-4 w-28 bg-gradient-to-r from-primary/80 via-primary/35 to-transparent sm:left-6" />
      </div>
    </header>
  );
}
