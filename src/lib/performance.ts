export const activityLabels: Record<string, string> = {
  medication: "دارو", purchase: "خرید دارو", blood_sugar: "قند خون", blood_pressure: "فشار خون",
  water_intake: "مصرف مایعات", urine_output: "دفع ادرار", bowel_movement: "کارکرد روده",
  laxative: "ملین", dvt_timer: "مراقبت DVT", dvt_measurement: "اندازه‌گیری دور پا",
  weight: "وزن", food_log: "تغذیه", medical_care:"مراقبت‌های پزشکی", hygiene_care:"مراقبت‌های بهداشتی", routine: "مراقبت‌های عمومی", mobility: "تحرک", note: "یادداشت بالینی", photo: "عکس بالینی",
  other: "سایر فعالیت‌ها",
};
export const performancePageSize = 25;
export type PerformanceData = {
  readings: {id:string;at:number;kind:string;values:(number|null)[]}[];
  total: number;
  counts: Record<string,number>;
  titles: string[];
  medications: {id:string; nameFa:string; dosage:string|null}[];
  users: {id:string; fullName:string}[];
  rows: {id:string; at:number; actor:string; kind:string; title:string; note:string; result:string; value:string; hasPhoto:boolean; offSchedule:boolean; scheduled:boolean}[];
};
