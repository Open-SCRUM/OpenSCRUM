import { useEffect, useState } from 'react';

/** What the server says about the first-run wizard. */
export type SetupState = {
  /** True only while there are no accounts. */
  open: boolean;
  /** The hosted service: the wizard creates the operator's account but no organisation. */
  multiTenant: boolean;
};

/**
 * Whether this install is waiting to be set up. Undefined while loading. Asked
 * again as the person moves between pages until the answer is no, which is
 * final: once there is an account there is never a wizard again.
 */
export function useSetupOpen(pathname: string) {
  const [state, setState] = useState<SetupState>();
  useEffect(() => {
    if (state?.open === false) return;
    fetch('/api/setup')
      .then((response) => response.json() as Promise<SetupState>)
      .then(setState, () => setState({ open: false, multiTenant: false }));
  }, [pathname]);
  return state;
}
