export interface OdooWorkOrder {
  id: number;
  name: string;
  partner: string;
  state: string;
}

export async function fetchOdooWorkOrders(): Promise<OdooWorkOrder[]> {
  const url = process.env.ODOO_URL;
  const db = process.env.ODOO_DB;
  const username = process.env.ODOO_USERNAME;
  const apiKey = process.env.ODOO_API_KEY;

  if (!url || !db || !username || !apiKey) return [];

  // Stub — real implementation uses JSON-RPC to Odoo
  return [];
}
