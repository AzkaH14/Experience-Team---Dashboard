import { AppHeader } from "@/components/dashboard/app-header";
import { ClientsQoLView } from "@/components/dashboard/clients-qol-view";
import { getClientListSlim } from "@/lib/clients-query";

export default function ClientsPage() {
  const clients = getClientListSlim();

  return (
    <>
      <AppHeader
        title="Client QoL"
        description="Quality of Life scores across all clients — filter by city"
      />
      <ClientsQoLView clients={clients} />
    </>
  );
}
