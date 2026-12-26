import {
  consoleChangeList,
  consoleCommandResult,
  consoleWorkspace,
  consoleWorkspaceList,
  type ConsoleChangeList,
  type ConsoleCommand,
  type ConsoleCommandName,
  type ConsoleCommandResult,
  type ConsoleWorkspace,
  type ConsoleWorkspaceList,
} from "@routiq/contracts/console";
import { call, read } from "../lib/request";

export type Cursor = string | undefined;

const address = (slug: string) => `/v1/workspaces/${encodeURIComponent(slug)}`;
const from = (cursor: Cursor) => (cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`);

export async function readWorkspaces(cursor: Cursor): Promise<ConsoleWorkspaceList> {
  return read(consoleWorkspaceList, await call("GET", `/v1/workspaces${from(cursor)}`));
}

export async function readWorkspace(slug: string): Promise<ConsoleWorkspace> {
  return read(consoleWorkspace, await call("GET", address(slug)));
}

export async function readChanges(slug: string, cursor: Cursor): Promise<ConsoleChangeList> {
  return read(consoleChangeList, await call("GET", `${address(slug)}/changes${from(cursor)}`));
}

export async function switchModule(name: ConsoleCommandName, command: ConsoleCommand): Promise<ConsoleCommandResult> {
  return read(consoleCommandResult, await call("POST", `/v1/commands/${name}`, command));
}
