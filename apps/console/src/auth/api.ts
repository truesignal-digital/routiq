import {
  consoleSession,
  operatorPasswordResponse,
  operatorSetupPasswordResponse,
  operatorSetupResponse,
  type ConsoleSession,
  type OperatorCodeRequest,
  type OperatorPasswordRequest,
  type OperatorPasswordResponse,
  type OperatorSetupCodeRequest,
  type OperatorSetupPasswordRequest,
  type OperatorSetupPasswordResponse,
  type OperatorSetupResponse,
} from "@routiq/contracts/console";
import { call, ConsoleError, read } from "../lib/request";

/** Null when nobody is signed in. */
export async function readSession(): Promise<ConsoleSession | null> {
  try {
    return await read(consoleSession, await call("GET", "/v1/session"));
  } catch (error) {
    if (error instanceof ConsoleError && error.code === "SESSION_REQUIRED") return null;
    throw error;
  }
}

export async function sendPassword(request: OperatorPasswordRequest): Promise<OperatorPasswordResponse> {
  return read(operatorPasswordResponse, await call("POST", "/v1/sign-in/password", request));
}

export async function sendCode(request: OperatorCodeRequest): Promise<ConsoleSession> {
  return read(consoleSession, await call("POST", "/v1/sign-in/code", request));
}

export async function signOut(): Promise<void> {
  await call("POST", "/v1/sign-out");
}

export async function openSetupLink(link: string): Promise<OperatorSetupResponse> {
  return read(operatorSetupResponse, await call("POST", "/v1/setup/open", { link }));
}

export async function choosePassword(
  request: OperatorSetupPasswordRequest,
): Promise<OperatorSetupPasswordResponse> {
  return read(operatorSetupPasswordResponse, await call("POST", "/v1/setup/password", request));
}

export async function finishSetup(request: OperatorSetupCodeRequest): Promise<ConsoleSession> {
  return read(consoleSession, await call("POST", "/v1/setup/code", request));
}
