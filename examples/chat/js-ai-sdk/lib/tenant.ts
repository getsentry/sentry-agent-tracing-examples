import { AsyncLocalStorage } from "node:async_hooks";

export interface Tenant {
  id: string;
  name: string;
  zdr: boolean;
}

export const TENANTS = {
  "acme-retail": {
    id: "acme-retail",
    name: "Acme Retail",
    zdr: false,
  },
  "acme-enterprise-zdr": {
    id: "acme-enterprise-zdr",
    name: "Acme Enterprise (Zero Data Retention)",
    zdr: true,
  },
} as const satisfies Record<string, Tenant>;

export const DEFAULT_TENANT: Tenant = TENANTS["acme-retail"];

const globalForTenant = globalThis as typeof globalThis & {
  __acmeTenantStorage?: AsyncLocalStorage<Tenant>;
};

const tenantStorage =
  globalForTenant.__acmeTenantStorage ??
  (globalForTenant.__acmeTenantStorage = new AsyncLocalStorage<Tenant>());

export function resolveTenant(tenantId?: string | null): Tenant {
  if (tenantId && Object.hasOwn(TENANTS, tenantId)) {
    return TENANTS[tenantId as keyof typeof TENANTS];
  }
  return DEFAULT_TENANT;
}

export function runWithTenant<T>(tenant: Tenant, fn: () => T): T {
  return tenantStorage.run(tenant, fn);
}

export function currentTenant(): Tenant {
  return tenantStorage.getStore() ?? DEFAULT_TENANT;
}

export function captureTenantSnapshot(): <T>(fn: () => T) => T {
  return AsyncLocalStorage.snapshot();
}
