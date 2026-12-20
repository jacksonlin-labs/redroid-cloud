import { CirclePlus, Search, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

export type CollectionFilter = {
  id: string;
  title: string;
  value: string;
  defaultValue: string;
  options: Array<{ label: string; value: string }>;
  onValueChange: (value: string) => void;
  showDefaultValue?: boolean;
};

export function CollectionToolbar({
  searchValue,
  onSearchChange,
  searchPlaceholder,
  filters,
  onReset,
  ariaLabel,
}: {
  searchValue: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder: string;
  filters: CollectionFilter[];
  onReset: () => void;
  ariaLabel?: string;
}) {
  const { t } = useTranslation();
  const isFiltered =
    Boolean(searchValue) ||
    filters.some((filter) => filter.value !== filter.defaultValue);

  return (
    <div
      role="search"
      aria-label={ariaLabel ?? t("business.listFilter")}
      className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative w-full sm:max-w-sm">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            value={searchValue}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            maxLength={100}
            className="pl-9"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          {filters.map((filter) => {
            const selected = filter.options.find(
              (option) => option.value === filter.value,
            );
            const active = filter.value !== filter.defaultValue;
            return (
              <Select
                key={filter.id}
                value={filter.value}
                onValueChange={filter.onValueChange}
              >
                <SelectTrigger
                  aria-label={filter.title}
                  className="h-9 min-w-32 border-dashed bg-background"
                >
                  <CirclePlus aria-hidden="true" className="size-4" />
                  <span>{filter.title}</span>
                  {(active || filter.showDefaultValue) && selected ? (
                    <Badge
                      variant="secondary"
                      className="rounded-sm px-1.5 font-normal"
                    >
                      {selected.label}
                    </Badge>
                  ) : null}
                </SelectTrigger>
                <SelectContent align="start">
                  {filter.options.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            );
          })}
        </div>
        {isFiltered ? (
          <Button variant="ghost" size="sm" onClick={onReset}>
            {t("common.reset")}
            <X aria-hidden="true" className="size-4" />
          </Button>
        ) : null}
      </div>
    </div>
  );
}
