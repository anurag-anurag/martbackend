import { requireThat } from '../domain.js';

export const document = async (Model, id, session, label) => {
  const row = await Model.findById(id).session(session);
  requireThat(row, 404, label + ' not found.');
  return row;
};
