// Role restrictions are stored separately from action permissions. Missing rows
// inherit the subscription, including for tenants created before this setting.
export const menuKeys = [
  'home','pos','orders','kds','online_orders','menu','tables','inventory',
  'loyalty','accounting','reports','expenses','multi_outlet','aggregators',
  'adstudio','bookings','ai','settings','staff','roles','kiosk','cloud_backup',
] as const;

export const menuPrefix='menu:';

export function restrictedMenus(role:string, rows:{key:string;allowed:boolean}[]){
  if(role==='owner')return [];
  return rows.filter(row=>!row.allowed && row.key.startsWith(menuPrefix))
    .map(row=>row.key.slice(menuPrefix.length));
}

export function availableFeatures(features:string[], restricted:string[]=[]){
  return features.filter(key=>!restricted.includes(key));
}

// Include local assistance without rewriting subscription prices or renewal records.
export function withLocalAssistant(features:string[], restricted:string[]=[]){
  const active=availableFeatures(features,restricted);
  if(active.includes('reports') && !active.includes('ai') && !restricted.includes('ai')) return [...active,'ai'];
  return active;
}
