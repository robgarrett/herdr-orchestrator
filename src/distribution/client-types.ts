/**
 * Defines main-agent client installation profiles and their registry so setup
 * can generate client-specific configuration independently of worker adapters.
 */

/** Main-agent MCP clients and worker adapters are independent choices. */
export interface ClientConfigurationOptions {
  readonly root: string;
  readonly node: string;
  readonly config: string;
  readonly state: string;
  readonly skillRoot?: string;
}

export interface ClientInstallation {
  readonly id: string;
  readonly displayName: string;
  readonly mcpFileName: string;
  skillRoot(configHome: string): string;
  configuration(options: ClientConfigurationOptions): Record<string, unknown>;
  guidance(fragmentPath: string): string;
}

export class ClientInstallationRegistry {
  private readonly profiles = new Map<string, ClientInstallation>();

  register(profile: ClientInstallation): void {
    if (!profile.id.trim() || this.profiles.has(profile.id)) throw new Error("Invalid or duplicate client installation ID.");
    this.profiles.set(profile.id, profile);
  }

  get(id: string): ClientInstallation {
    const profile = this.profiles.get(id);
    if (!profile) throw new Error(`No client installation registered for ${id}.`);
    return profile;
  }
}
