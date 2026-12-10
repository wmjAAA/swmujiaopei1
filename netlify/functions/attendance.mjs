import {getStore} from '@netlify/blobs';
import site from '../../lib/site.mjs';

const store = () => getStore({name:'training-attendance', consistency:'strong'});
const bucket = {
  async head(key) {
    const {blobs} = await store().list({prefix:key});
    const record = blobs.find(blob => blob.key === key);
    if (!record) return null;
    if (!record.etag) throw new Error('The published dataset has no ETag');
    return {etag:record.etag};
  },
  async get(key) {
    const data = await store().get(key, {type:'json'});
    return data ? {async json() { return data; }} : null;
  },
  async put(key, body, {onlyIf}) {
    const options = onlyIf.etagMatches
      ? {onlyIfMatch:onlyIf.etagMatches}
      : {onlyIfNew:true};
    const written = await store().set(key, body, options);
    return written.modified ? {etag:written.etag} : null;
  }
};

export default function handler(request) {
  return site.fetch(request, {
    ADMIN_PASSWORD:process.env.ADMIN_PASSWORD,
    LOOKUP_KEY:process.env.LOOKUP_KEY,
    BUCKET:bucket
  });
}

export const config = {
  path: ['/', '/admin', '/admin/', '/api/lookup', '/api/preview', '/api/publish', '/check-in', '/api/check-in', '/api/check-in/activity', '/api/admin/activities']
};

