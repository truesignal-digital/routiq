import { useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { PageContainer } from "@/components/page-container";
import { PoweredByRoutiq, RoutiqLogo, useCompanyLogo } from "@/components/brand/routiq-logo";
import { appPage } from "../auth/after-sign-in.js";
import { useSignOut } from "../auth/sign-out.js";
import { sessionStore } from "../auth/store.js";
import { ChangeMyPinForm } from "../members/ChangeMyPinForm.js";

/**
 * Where a member lands while their PIN is one someone else set (provisioning,
 * add-member, reset-member-pin): the API answers nothing else until they
 * choose their own (owner decision 2026-12-14). Outside the shell, like the
 * sign-in page, because every read behind the shell would be refused.
 */
export function ChoosePinScreen() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const page = appPage(useRouter(), useSearch({ from: "/choose-pin" }).redirect) ?? "/";
  const queryClient = useQueryClient();
  const signOut = useSignOut();
  const companyLogo = useCompanyLogo();
  // The form dismisses itself after it commits too; only a dismissal before that is leaving.
  const changed = useRef(false);

  async function done() {
    changed.current = true;
    sessionStore.pinChosen();
    // `me` still says a change is due: read it afresh before the shell does.
    await queryClient.resetQueries();
    void navigate({ href: page });
  }

  return (
    <PageContainer className="flex min-h-dvh flex-col justify-center py-10">
      <h1 className="mb-6">
        <RoutiqLogo markClassName="size-10" wordmarkClassName="text-2xl" />
      </h1>
      <ChangeMyPinForm
        kind="edit-in-place"
        title={t("pin.chooseTitle")}
        description={t("pin.chooseHint")}
        cancelLabel={t("pin.signOutInstead")}
        onDone={() => void done()}
        // Cancel here is leaving: sign out rather than strand the member on a page nothing else opens.
        onDismiss={() => {
          if (!changed.current) signOut();
        }}
      />
      <footer className="mt-10 flex justify-center empty:hidden">
        <PoweredByRoutiq companyLogo={companyLogo} />
      </footer>
    </PageContainer>
  );
}
