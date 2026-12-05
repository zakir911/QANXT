import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

/**
 * The name of the thing a detail page is showing, for the breadcrumb in the shell.
 *
 * The shell can derive "Test runs" from the route, but only the page knows the run is called
 * "Meridian Freight — form level, all". Without this the trail read "Test runs › Detail",
 * which gives you the link back and tells you nothing about where you are.
 *
 * A page sets it with `useBreadcrumbName(...)` and it clears itself on the way out, so a
 * stale name cannot survive onto the next page.
 */
const Ctx = createContext<{ name: string | null; setName: (n: string | null) => void }>({
  name: null, setName: () => {}
});

export function BreadcrumbProvider({ children }: { children: ReactNode }) {
  const [name, setName] = useState<string | null>(null);
  return <Ctx.Provider value={{ name, setName }}>{children}</Ctx.Provider>;
}

/** Read by the shell. */
export function useBreadcrumbName() {
  return useContext(Ctx).name;
}

/** Called by a detail page with whatever it is showing. Undefined while it loads. */
export function useSetBreadcrumbName(name: string | null | undefined) {
  const { setName } = useContext(Ctx);
  useEffect(() => {
    setName(name ?? null);
    return () => setName(null);
  }, [name, setName]);
}
