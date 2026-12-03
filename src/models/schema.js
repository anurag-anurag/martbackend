import mongoose from 'mongoose';

export const { Schema } = mongoose;

export const oid = (ref, extra = {}) => ({
  type: Schema.Types.ObjectId,
  ref,
  ...extra,
});

export const str = (extra = {}) => ({ type: String, trim: true, ...extra });

export const integer = (extra = {}) => ({
  type: Number,
  min: 0,
  validate: Number.isSafeInteger,
  default: 0,
  ...extra,
});

export const req = { required: true };

export const embedded = (fields) => new Schema(fields, { _id: false });

export const model = (name, fields, indexes = []) => {
  const schema = new Schema(fields, { timestamps: true, strict: "throw" });
  for (const [fields, options] of indexes) schema.index(fields, options);
  return mongoose.model(name, schema);
};
