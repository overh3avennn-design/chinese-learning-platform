#!/usr/bin/env bash
# Existing isolated prerequisites. Test containers and the image belong only to this run.
set -euo pipefail
valid_id() { [[ "$1" =~ ^[a-z0-9]{12,32}$ ]]; }
endpoint() {
  local data url
  data=$(yc serverless container get --id "$1" --format json)
  jq -e --arg folder "$FOLDER" --arg name "$2" '.folder_id==$folder and .name==$name' <<<"$data" >/dev/null || return 1
  url=$(jq -er .url <<<"$data")
  [[ "$url" == "https://$1.containers.yandexcloud.net" || "$url" == "https://$1.containers.yandexcloud.net/" ]] || return 1
  printf '%s' "${url%/}"
}
rollback() {
  valid_id "$1" || return 1
  yc serverless container revision get --id "$1" --format json |
    jq -e --arg target "$TARGET" '.container_id==$target' >/dev/null || return 1
  yc serverless container rollback --id "$TARGET" --revision-id "$1" >/dev/null
}
valid_id "$FOLDER"
if [[ "$OPERATION" == rollback ]]; then
  valid_id "$TARGET"
  endpoint "$TARGET" chineasy-ai-staging >/dev/null
  rollback "$ROLLBACK_REVISION"
  exit
fi
[[ "$OPERATION" == probe || "$OPERATION" == deploy ]]
for id in "$RUNTIME" "$REGISTRY"; do valid_id "$id"; done
run="pr17-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
resources() { node ai-worker/trial-resources.mjs "$@"; }
trap 'resources cleanup' EXIT
trap 'exit 1' INT TERM
if [[ "$OPERATION" == deploy ]]; then
  for id in "$LOCKBOX" "$VERSION"; do valid_id "$id"; done
  [[ "$BUDGET_API" =~ ^https://functions.yandexcloud.net/([a-z0-9]+)$ ]]
  function_id=${BASH_REMATCH[1]}
  [[ "$function_id" != d4e5l7ms6jgosooeo1be ]]
  yc serverless function get --id "$function_id" --format json |
    jq -e --arg folder "$FOLDER" '.folder_id==$folder and .name=="chineasy-api-staging"' >/dev/null
fi
PROBE=$(resources create probe)
probe_url=$(endpoint "$PROBE" "$run-probe")
yc container registry configure-docker >/dev/null
image="cr.yandex/$REGISTRY/$run:$run"
docker build --provenance=false -f ai-worker/Dockerfile --platform linux/amd64 --tag "$image" .
docker push "$image"
digest=$(docker image inspect "$image" --format '{{index .RepoDigests 0}}')
[[ "$digest" == "cr.yandex/$REGISTRY/$run@sha256:"* ]]
resources pushed "${digest##*@}"
deploy() {
  yc serverless container revision deploy --container-id "$1" --environment "$2" \
    --service-account-id "$RUNTIME" --image "$digest" --memory 512MB --cores 1 \
    --execution-timeout 160s --concurrency 8 --min-instances 0 --zone-instances-limit 1 \
    "${@:3}" >/dev/null
}
deploy "$PROBE" PROBE_ONLY=true
YC_PROBE_TOKEN=$(yc iam create-token) node ai-worker/check-transport.mjs "$probe_url" --private
if [[ "$OPERATION" == probe ]]; then exit; fi
TARGET=$(resources create chat)
target_url=$(endpoint "$TARGET" "$run-chat")
ORIGIN=$target_url
expiry=$(date -u -d '+30 minutes' +%FT%TZ)
deploy "$TARGET" "AI_TRIAL=pr17,TRIAL_EXPIRES=$expiry,ALLOWED_ORIGINS=$ORIGIN,BUDGET_API=$BUDGET_API,QWEN_BASE_URL=https://polza.ai/api/v1,QWEN_REASONING=none,QWEN_VISION_REASONING=none" \
  --secret "id=$LOCKBOX,version-id=$VERSION,key=TRIAL_ACCESS,environment-variable=TRIAL_ACCESS" \
  --secret "id=$LOCKBOX,version-id=$VERSION,key=QWEN_API_KEY,environment-variable=QWEN_API_KEY" \
  --secret "id=$LOCKBOX,version-id=$VERSION,key=AI_SERVICE_KEY,environment-variable=AI_SERVICE_KEY"
# Confirm the paid endpoint rejects anonymous POSTs before allowing external access.
YC_PROBE_TOKEN=$(yc iam create-token) node ai-worker/check-trial.mjs "$target_url"
resources publish
curl -fsS --max-time 25 "$target_url/trial" -o /dev/null
curl -fsS --max-time 15 -X OPTIONS -H "Origin: $ORIGIN" -D - "$target_url/" |
  tr -d '\r' | grep -Fxi "access-control-allow-origin: $ORIGIN"
echo "Trial URL $target_url/trial until $expiry. Website unchanged."
echo "Trial URL $target_url/trial until $expiry" >> "$GITHUB_STEP_SUMMARY"
sleep "$(( $(date -u -d "$expiry" +%s) - $(date -u +%s) + 165 ))"
