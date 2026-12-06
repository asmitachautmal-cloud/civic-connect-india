import { createServerFn } from "@tanstack/react-start";
import {
  deleteLocalRecords,
  insertLocalRecord,
  listLocalRecords,
  localRewardAction,
  saveLocalFile,
  updateLocalRecords,
  readLocalFile,
  type LocalFilter,
  type LocalTable,
} from "@/lib/sqlite.server";

type ListInput = {
  table: LocalTable;
  filters?: LocalFilter[];
  orderBy?: string;
  ascending?: boolean;
  limit?: number;
  include?: string[];
};
type WriteInput = { table: LocalTable; values: Record<string, any> | Record<string, any>[] };
type UpdateInput = { table: LocalTable; filters?: LocalFilter[]; values: Record<string, any> };

export const listCivicRecords = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => input as ListInput)
  .handler(({ data }) => listLocalRecords(data));

export const createCivicRecords = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => input as WriteInput)
  .handler(({ data }) => insertLocalRecord(data.table, data.values));

export const updateCivicRecords = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => input as UpdateInput)
  .handler(({ data }) => updateLocalRecords(data));

export const deleteCivicRecords = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => input as { table: LocalTable; filters: LocalFilter[] })
  .handler(({ data }) => deleteLocalRecords(data.table, data.filters));

export const civicRewardsAction = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => input as {
    action: "award" | "summary" | "redeem";
    input: Record<string, any>;
  })
  .handler(({ data }) => localRewardAction(data.action, data.input));

export const saveCivicFile = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => input as { bucket: string; userId: string; dataUrl: string })
  .handler(({ data }) => saveLocalFile(data.bucket, data.userId, data.dataUrl));

export const readCivicFile = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => input as { path: string })
  .handler(({ data }) => readLocalFile(data.path));
