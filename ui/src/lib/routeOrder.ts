/**
 * The order routes were entered in: router extra routes and subnet host routes. Neutron keeps
 * them as a set and lists them in its own order (usually by destination), so the order people
 * typed them in is remembered here, per router / subnet, in this browser, and lists show the
 * routes in that order (routes added elsewhere follow, in Neutron's order).
 */
import { cidrText, parseCidr } from "./ipmath";

type Route = { destination: string; nexthop: string };
type Scope = "router" | "subnet";

const storeKey = (scope: Scope, id: string) => `rassvet.routeOrder.${scope}.${id}`;

/** Same route, however its destination was written (10.0.0.0/8 = 10.0.0.0/08). */
export const routeId = (r: Route) => {
  const c = parseCidr(r.destination.trim());
  return `${c ? cidrText(c) : r.destination.trim().toLowerCase()}|${r.nexthop.trim().toLowerCase()}`;
};

function read(scope: Scope, id: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(storeKey(scope, id)) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** Remember `routes` as the order of this router's / subnet's routes. */
export function rememberRouteOrder(scope: Scope, id: string, routes: Route[]) {
  try {
    if (routes.length) localStorage.setItem(storeKey(scope, id), JSON.stringify(routes.map(routeId)));
    else localStorage.removeItem(storeKey(scope, id));
  } catch {
    /* storage unavailable: Neutron's order is shown */
  }
}

/** `routes` in the remembered order; routes not remembered keep Neutron's order, after them. */
export function inRouteOrder<T extends Route>(scope: Scope, id: string, routes: T[]): T[] {
  const order = read(scope, id);
  if (!order.length) return routes;
  const at = new Map(order.map((k, i) => [k, i]));
  return routes
    .map((r, i) => ({ r, i, o: at.get(routeId(r)) }))
    .sort((a, b) => (a.o ?? order.length + a.i) - (b.o ?? order.length + b.i))
    .map((x) => x.r);
}

/**
 * The order after a change: removed routes replaced in place by the added ones (an edit keeps
 * its row), other added routes at the end.
 */
export function changedRouteOrder<T extends Route>(before: T[], add: T[], remove: T[]): T[] {
  const gone = new Set(remove.map(routeId));
  const out: T[] = [];
  const rest = [...add];
  for (const r of before) {
    if (!gone.has(routeId(r))) out.push(r);
    else if (rest.length && remove.length === add.length) out.push(rest.shift()!);
  }
  return [...out, ...rest.filter((r) => !out.some((x) => routeId(x) === routeId(r)))];
}
