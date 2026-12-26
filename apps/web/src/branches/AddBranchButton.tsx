import { useState } from "react";
import { Plus } from "lucide-react";
import { useCommandLabel } from "@/commands/labels.js";
import { Button } from "@/components/ui/button";
import { CreateBranchDialog } from "./CreateBranchDialog.js";

/** The Branches tab's one main button, with the form it opens. */
export function AddBranchButton() {
  const label = useCommandLabel();
  const [adding, setAdding] = useState(false);
  return (
    <>
      <Button type="button" onClick={() => setAdding(true)}>
        <Plus className="size-4" aria-hidden />
        {label("create-branch")}
      </Button>
      <CreateBranchDialog open={adding} onOpenChange={setAdding} onCreated={() => setAdding(false)} />
    </>
  );
}
