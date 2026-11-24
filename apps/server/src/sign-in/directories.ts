import type { SignInProvider } from '@openscrum/shared';
import type { ProviderApp } from '../auth.ts';
import type { Directory } from './directory.ts';
import { googleDirectory } from './google.ts';
import { microsoftDirectory } from './microsoft.ts';

/**
 * The directories of the providers the instance has an app for. The apps can
 * change while the server runs (an administrator sets them in the app), so
 * this asks for them each time, and only builds the directories again when
 * they are different ones.
 */
export function directoriesFor(apps: () => Partial<Record<SignInProvider, ProviderApp>>) {
  let built: Partial<Record<SignInProvider, ProviderApp>> | undefined;
  let directories: Partial<Record<SignInProvider, Directory>> = {};
  return () => {
    const current = apps();
    if (current !== built) {
      built = current;
      directories = {
        microsoft: current.microsoft && microsoftDirectory(current.microsoft),
        google: current.google && googleDirectory(current.google),
      };
    }
    return directories;
  };
}
