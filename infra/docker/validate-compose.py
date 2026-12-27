#!/usr/bin/env python3
"""الدفعة 30: تحقق بنيوي من حزم Docker/Compose بلا Docker.

يُستخدم حيث لا يتوفر Docker (كما في بيئة الدفعة 30) لإثبات
بنية الملفات، ولا يدّعي نجاح بناء أو تشغيل حاويات. حيث يتوفر
Docker فالحكم النهائي: docker compose config + build + up.

يفحص: الخدمات السبع، healthchecks، منافذ loopback فقط وقاعدة
بلا منفذ، شبكة backend داخلية والواجهات خارجها، حدود موارد
وسجلات مدوّرة، cap_drop/no-new-privileges، ملفات تعريف
migrate/seed منفصلة، أسرار تجريبية موسومة demo- في التطوير
ومطلوبة بلا افتراضي في تجاوز الإنتاج، تعطيل seed إنتاجياً،
وDockerfiles غير جذر بلا أسرار مضمّنة.
"""
import pathlib
import re
import sys

try:
    import yaml
except ImportError:
    print("FAIL: PyYAML غير متاح — ثبّته أو استخدم docker compose config")
    sys.exit(2)

ROOT = pathlib.Path(__file__).resolve().parents[2]
checks = []


def check(name, ok, detail=""):
    checks.append((name, bool(ok), detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f" — {detail}" if detail and not ok else ""))


base = yaml.safe_load((ROOT / "docker-compose.yml").read_text())
prod = yaml.safe_load((ROOT / "docker-compose.prod.yml").read_text())
services = base["services"]

check("الخدمات: db+migrate+seed+api+أربع واجهات",
      set(services) == {"db", "migrate", "seed", "api", "admin", "store", "seller", "driver"},
      str(sorted(services)))

for name in ["db", "api"]:
    check(f"healthcheck في {name}", "healthcheck" in services[name])
for name in ["admin", "store", "seller", "driver"]:
    df = (ROOT / "apps" / name / "Dockerfile").read_text()
    check(f"healthcheck في Dockerfile واجهة {name}", "HEALTHCHECK" in df)

check("قاعدة البيانات بلا منفذ منشور", "ports" not in services["db"])
for name in ["api", "admin", "store", "seller", "driver"]:
    ports = services[name].get("ports", [])
    check(f"منافذ {name} loopback فقط",
          ports and all(str(p).startswith("127.0.0.1:") for p in ports), str(ports))

check("شبكة backend داخلية", base["networks"]["backend"].get("internal") is True)
check("القاعدة على backend فقط", services["db"]["networks"] == ["backend"])
for name in ["admin", "store", "seller", "driver"]:
    check(f"واجهة {name} خارج شبكة القاعدة", services[name]["networks"] == ["frontend"])
check("API على الشبكتين", set(services["api"]["networks"]) == {"backend", "frontend"})

for name, svc in services.items():
    check(f"حدود موارد {name}", "mem_limit" in svc and "cpus" in svc)
    log = svc.get("logging", {})
    check(f"سجلات مدوّرة {name}",
          log.get("driver") == "json-file"
          and log.get("options", {}).get("max-size")
          and log.get("options", {}).get("max-file"))
    check(f"تصليب {name} cap_drop/no-new-privileges",
          svc.get("cap_drop") == ["ALL"]
          and "no-new-privileges:true" in svc.get("security_opt", []))
    check(f"لا privileged في {name}", not svc.get("privileged"))

check("migrate ملف تعريف منفصل بلا إعادة تشغيل",
      services["migrate"].get("profiles") == ["migrate"]
      and services["migrate"].get("restart") == "no")
check("seed ملف تعريف منفصل بلا إعادة تشغيل",
      services["seed"].get("profiles") == ["seed"]
      and services["seed"].get("restart") == "no")
check("API لا يعتمد على migrate/seed (خطوة مضبوطة يدوياً)",
      set(services["api"].get("depends_on", {})) == {"db"})
check("أحجام مسماة: قاعدة وتخزين ونسخ",
      set(base["volumes"]) == {"db-data", "storage", "backups"})

api_env = services["api"]["environment"]
secret_keys = [k for k in api_env if "SECRET" in k or k.endswith("_KEY")]
check("أسرار تطوير Compose موسومة demo- (يرفضها الإنتاج)",
      secret_keys and all("demo-local-only" in str(api_env[k]) for k in secret_keys),
      str(secret_keys))
check("CORS تطوير مغلق افتراضياً", api_env.get("CORS_ORIGINS") == "${CORS_ORIGINS:-}")
check("OTP تطوير تجريبي موسوم صراحة",
      api_env.get("SMS_PROVIDER") == "mock" and api_env.get("AUTH_DEV_OTP_EXPOSE") == "true")

prod_api = prod["services"]["api"]["environment"]
check("إنتاج: NODE_ENV=production", prod_api.get("NODE_ENV") == "production")
for key in secret_keys + ["SMS_API_KEY"]:
    check(f"إنتاج: {key} مطلوب بلا افتراضي",
          ":?" in str(prod_api.get(key, "")) and "demo-" not in str(prod_api.get(key, "")))
check("إنتاج: لا OTP تجريبي ولا Seed ولا مفتاح نسخ تجريبي",
      prod_api.get("AUTH_DEV_OTP_EXPOSE") == "false"
      and prod_api.get("ALLOW_REFERENCE_SEED") == "false"
      and prod_api.get("SEED_DEMO_DATA") == "false"
      and prod_api.get("BACKUP_KEY_IS_DEMO") == "false")
check("إنتاج: كوكيز آمنة وTLS بروكسي صريح ونسخ مجدول",
      prod_api.get("COOKIE_SECURE") == "true"
      and prod_api.get("TLS_TERMINATION") == "proxy"
      and prod_api.get("TRUST_PROXY") == "true"
      and prod_api.get("BACKUP_SCHEDULE_ENABLED") == "true")
check("إنتاج: seed معطّلة بملف تعريف وإنتاج",
      prod["services"]["seed"].get("profiles") == ["seed-disabled-in-production"]
      and prod["services"]["seed"]["environment"].get("NODE_ENV") == "production")
check("إنتاج: كلمات مرور قاعدة مطلوبة بلا افتراضي",
      ":?" in str(prod["services"]["db"]["environment"]["POSTGRES_PASSWORD"]))

dockerfiles = {
    "api": ROOT / "services/api/Dockerfile",
    **{a: ROOT / f"apps/{a}/Dockerfile" for a in ["admin", "store", "seller", "driver"]},
}
for name, path in dockerfiles.items():
    text = path.read_text()
    check(f"Dockerfile {name}: مستخدم غير جذر", "\nUSER node" in text)
    check(f"Dockerfile {name}: بلا سر مضمّن",
          not re.search(r"(SECRET|PASSWORD|API_KEY)\s*=\s*[^\s$][^\s]{7,}", text))
api_df = dockerfiles["api"].read_text()
check("Dockerfile API: هدفا runtime وmigrate",
      "AS runtime" in api_df and "AS migrate" in api_df)
check("Dockerfile API: ترحيل deploy فقط افتراضياً بلا seed",
      'CMD ["npx", "prisma", "migrate", "deploy"]' in api_df)

failed = [c for c in checks if not c[1]]
print(f"\n{len(checks) - len(failed)}/{len(checks)} فحصاً بنيوياً ناجحاً")
if failed:
    print("فشل:", ", ".join(c[0] for c in failed))
    sys.exit(1)
