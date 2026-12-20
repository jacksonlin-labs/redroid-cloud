import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import {
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from "@/features/controller/ported/components/ui";
import { FieldError } from "@/features/controller/ported/components/business";
import { instanceNameSchema, type InstanceNameValues } from "../schema";
import type { Instance } from "@/features/controller/ported/lib/api";

export function EditInstanceSheet({
  instance,
  open,
  onOpenChange,
  onSubmit,
  busy,
}: {
  instance: Instance;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (values: InstanceNameValues) => void;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const form = useForm<InstanceNameValues>({
    resolver: zodResolver(instanceNameSchema),
    defaultValues: { displayName: instance.displayName },
  });
  useEffect(() => {
    form.reset({ displayName: instance.displayName });
  }, [form, instance]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange} className="max-w-lg">
      <DialogContent className="p-0">
        <DialogHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <DialogTitle>{t("instanceUi.edit.title")}</DialogTitle>
            <DialogDescription>
              {t("instanceUi.edit.description")}
            </DialogDescription>
          </div>
          <DialogClose />
        </DialogHeader>
        <form
          id="edit-instance-form"
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={form.handleSubmit(onSubmit)}
        >
          <DialogBody className="space-y-2 px-5 py-5">
            <Label htmlFor="edit-display-name">
              {t("instanceUi.edit.name")}
            </Label>
            <Input
              id="edit-display-name"
              autoFocus
              {...form.register("displayName")}
            />
            <FieldError message={form.formState.errors.displayName?.message} />
            <p className="font-mono text-xs text-muted-foreground">
              {instance.id}
            </p>
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={busy}
            >
              {t("common.cancel")}
            </Button>
            <Button type="submit" form="edit-instance-form" disabled={busy}>
              {busy ? t("instanceUi.saving") : t("instanceUi.edit.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
