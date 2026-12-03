import { Notification,User } from '../models.js';

export async function listNotifications(user) {
  const muted=user.notifications?.muted || [];
  const filter={roles:user.role,...(muted.length&&{kind:{$nin:muted}})};
  const [notices,unread]=await Promise.all([
    Notification.find(filter).sort({createdAt:-1}).limit(100).lean(),
    Notification.countDocuments({...filter,readBy:{$ne:user.id}}),
  ]);
  return {unread,items:notices.map(({readBy,roles:_roles,key:_key,...item})=>({...item,read:readBy.some(id=>String(id)===user.id)}))};
}
export const markNotifications=(user,id)=>Notification.updateMany({roles:user.role,...(id&&{_id:id})},{$addToSet:{readBy:user.id}});
export const setNoticePreferences=(id,notifications)=>User.updateOne({_id:id},{notifications});
