// The on-disk format is a JSON object. Never look up inherited properties.
import type { CredentialProfile, Credentials, Config, Profiles } from "./config.js";
import { safeProfileName } from "./validators.js";

export function getProfile(creds: Credentials, name: string): CredentialProfile | undefined {
  return Object.hasOwn(creds.profiles, name) ? Reflect.get(creds.profiles, name) : undefined;
}

export function setProfile(creds: Credentials, name: string, value: CredentialProfile): void {
  Reflect.set(creds.profiles, safeProfileName(name), value);
}

export function deleteProfile(creds: Credentials, name: string): void {
  Reflect.deleteProperty(creds.profiles, safeProfileName(name));
}

export function getProfileConfig(profiles: Profiles, name: string): Config | undefined {
  return Object.hasOwn(profiles.profiles, name) ? Reflect.get(profiles.profiles, name) : undefined;
}

export function setProfileConfig(profiles: Profiles, name: string, value: Config): void {
  Reflect.set(profiles.profiles, safeProfileName(name), value);
}

export function deleteProfileConfig(profiles: Profiles, name: string): void {
  Reflect.deleteProperty(profiles.profiles, safeProfileName(name));
}
