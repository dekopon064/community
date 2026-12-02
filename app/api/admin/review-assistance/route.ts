import {requireAdmin} from '@/app/lib/auth/admin';
import {getReviewRpcClient} from '@/app/lib/review/server';
import {assistanceRequest} from '@/app/lib/review/assistance-handler';
const deps={authorize:requireAdmin,client:getReviewRpcClient};
export function GET(request:Request){return assistanceRequest(request,deps);}
export function POST(request:Request){return assistanceRequest(request,deps);}
