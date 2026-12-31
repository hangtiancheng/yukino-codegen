import { type ReactNode } from "react";
import { useMediaQuery } from "@/shared/lib/use-media-query";
import { cn } from "cn";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";

export type DataTableColumn<TRecord> = {
  readonly key: string;
  readonly header: ReactNode;
  readonly className?: string;
  readonly render: (record: TRecord) => ReactNode;
};

export type DataTableProps<TRecord> = {
  readonly columns: ReadonlyArray<DataTableColumn<TRecord>>;
  readonly records: ReadonlyArray<TRecord>;
  readonly getRowKey: (record: TRecord) => string | number;
  readonly empty?: ReactNode;
  readonly className?: string;
};

export function DataTable<TRecord>({
  columns,
  records,
  getRowKey,
  empty,
  className,
}: DataTableProps<TRecord>): ReactNode {
  const compact = useMediaQuery("(width < 1024px)");
  if (records.length === 0) {
    return <>{empty}</>;
  }

  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl bg-card shadow-soft ring-1 ring-foreground/10",
        className,
      )}
    >
      {compact ? (
        <div className="divide-y">
          {records.map((record) => (
            <dl key={getRowKey(record)} className="grid gap-3 p-4 text-sm">
              {columns.map((column) => (
                <div
                  key={column.key}
                  className="grid grid-cols-[5rem_minmax(0,1fr)] items-start gap-2"
                >
                  <dt className="font-medium text-muted-foreground">
                    {column.header}
                  </dt>
                  <dd className="min-w-0 wrap-anywhere [&_.truncate]:max-w-full">
                    {column.render(record)}
                  </dd>
                </div>
              ))}
            </dl>
          ))}
        </div>
      ) : (
        <Table>
          <TableHeader className="bg-muted/40">
            <TableRow className="hover:bg-transparent">
              {columns.map((column) => (
                <TableHead
                  key={column.key}
                  className="h-9 px-3 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase"
                >
                  {column.header}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {records.map((record) => (
              <TableRow key={getRowKey(record)} className="align-top">
                {columns.map((column) => (
                  <TableCell
                    key={column.key}
                    className={cn(
                      "px-3 py-2.5 text-[13px] whitespace-normal",
                      column.className,
                    )}
                  >
                    {column.render(record)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
