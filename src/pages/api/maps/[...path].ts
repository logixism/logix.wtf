import type { APIRoute } from "astro";
import { mapService } from "../../../server/maps";

export const GET: APIRoute = ({ params }) => mapService.handle(params.path ?? "");
