import { useState, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { RoutiqLogo } from "./components/brand/routiq-logo.js";
import { Button } from "./components/ui/button.js";
import { CatalogLoadError } from "./i18n/catalogs.js";
import { loadStartLanguage, startI18n } from "./i18n/index.js";

/** A page with nothing on it for longer than this looks broken. */
const SAY_SLOW_AFTER_MS = 5_000;

/**
 * Draws the app once the words of this device's language are here, so nothing
 * is ever drawn without them. While they are slow to come it says that; when
 * they do not arrive it says so and starts over on a tap, or by itself when the
 * connection is back.
 */
export async function startApp(root: Root, app: ReactNode): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    const slow = setTimeout(() => root.render(<StartSlow />), SAY_SLOW_AFTER_MS);
    try {
      startI18n(await loadStartLanguage().finally(() => clearTimeout(slow)));
      break;
    } catch (error) {
      if (!(error instanceof CatalogLoadError)) throw error;
      await retryAsked(root, attempt);
      if (error.needsReload && navigator.onLine) {
        window.location.reload();
        return;
      }
    }
  }
  root.render(app);
}

function retryAsked(root: Root, attempt: number): Promise<void> {
  return new Promise((resolve) => {
    const retry = () => {
      window.removeEventListener("online", retry);
      resolve();
    };
    window.addEventListener("online", retry);
    root.render(<StartFailed key={attempt} onRetry={retry} />);
  });
}

/** Both screens speak both languages, written here: the catalogs are what is missing. */
function StartPage({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center px-6 py-10">
      <h1>
        <RoutiqLogo markClassName="size-10" wordmarkClassName="text-2xl" />
      </h1>
      {children}
    </main>
  );
}

const StartSlow = () => (
  <StartPage>
    <div role="status" className="mt-6 flex flex-col gap-3 text-sm">
      <p lang="fr">La connexion est lente. ROUTIQ s'ouvre dès que possible.</p>
      <p lang="en">The connection is slow. ROUTIQ opens as soon as it can.</p>
    </div>
  </StartPage>
);

function StartFailed({ onRetry }: { onRetry: () => void }) {
  const [retrying, setRetrying] = useState(false);
  return (
    <StartPage>
      <div role="alert" className="mt-6 flex flex-col gap-3 text-sm">
        <p lang="fr">Impossible d'ouvrir ROUTIQ. Vérifiez votre connexion, puis réessayez.</p>
        <p lang="en">ROUTIQ could not be opened. Check your connection, then try again.</p>
      </div>
      <Button
        type="button"
        className="mt-6"
        disabled={retrying}
        onClick={() => {
          setRetrying(true);
          onRetry();
        }}
      >
        <span>
          <span lang="fr">Réessayer</span> / <span lang="en">Try again</span>
        </span>
      </Button>
    </StartPage>
  );
}
