import { readLocationReview } from '@/app/lib/review/location-review-store';
import { requireAdmin } from '@/app/lib/auth/admin';
import { getReviewRpcClient } from '@/app/lib/review/server';
import { ContentFilterStore } from '@/app/lib/review/content-filter-store';
import { DatabaseReviewStore } from '@/app/lib/review/database-store';
import { locationResearchRequest } from '@/app/lib/review/location-research-handler';
import { readOfficialPage } from '@/app/lib/review/location-official-page';

export async function POST(request:Request) {
  return locationResearchRequest(request,{
    authorize:requireAdmin,
    readOfficial:readOfficialPage,
    page:offset=>new DatabaseReviewStore(getReviewRpcClient()).list('facts',offset),
    review:(id,source)=>readLocationReview(getReviewRpcClient(),id,source),
    filters:()=>new ContentFilterStore(getReviewRpcClient()),
  });
}
