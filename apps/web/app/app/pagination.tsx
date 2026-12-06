import { maxPage } from "./catalog-data";

export function Pagination({
  data,
  label,
  onPage,
}: {
  data: { page: number; limit: number; total: number };
  label: string;
  onPage: (page: number) => void;
}) {
  return (
    <nav className="workspace-pagination" aria-label={label}>
      <button
        type="button"
        disabled={data.page <= 1}
        onClick={() => onPage(data.page - 1)}
      >
        Previous page
      </button>
      <span>
        Page {data.page} · {data.total}{" "}
        {data.total === 1 ? "record" : "records"}
      </span>
      <button
        type="button"
        disabled={data.page >= maxPage || data.page * data.limit >= data.total}
        onClick={() => onPage(data.page + 1)}
      >
        Next page
      </button>
    </nav>
  );
}
