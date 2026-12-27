/** أنواع المناطق كما تُقرأ من PostgreSQL (DB-7: لا بيانات مناطق في الكود). */
export interface Governorate {
  code: string;
  nameAr: string;
  nameEn: string;
}

export interface District {
  code: string;
  governorateCode: string;
  nameAr: string;
  nameEn: string;
  /** true للعيّنة الحالية (صنعاء/عدن/تعز) حتى استكمال المديريات رسمياً. */
  isSample: boolean;
}

export interface Neighborhood {
  id: string;
  code: string;
  governorateCode: string;
  districtCode: string;
  nameAr: string;
  nameEn: string;
  isSample: boolean;
}
