import datetime
import json
import sys
import traceback

from conf import settings
from srm_tools.logger import logger

def report_failure_to_container_log(operation_name: str, error: str, is_test: bool = False):
    # Cronicle captures a job's stdout into its own job log, so a plain print never reaches
    # `kubectl logs` / Azure Container Insights. Write one JSON line to the container's stdout
    # (PID 1) instead; MONITORING.md documents how to query these lines by `event`.
    line = json.dumps({
        'timestamp': datetime.datetime.now(datetime.timezone.utc).isoformat(),
        'level': 'error',
        'event': 'etl_job_failed_test' if is_test else 'etl_job_failed',
        'env': settings.ENV_NAME,
        'operation': operation_name,
        'error': error[-2000:],
    }, ensure_ascii=False)
    try:
        with open('/proc/1/fd/1', 'a') as container_stdout:
            container_stdout.write(line + '\n')
    except OSError:
        sys.stderr.write(line + '\n')

def invoke_on(func, name, is_test=False, on_success=None, on_failure=None):
    # Failure emails come from Cronicle (each event's "Notify on failure"), so a failure is
    # only logged here and re-raised for Cronicle to mark the job as failed.
    try:
        func()
        if on_success:
            on_success()
    except Exception as e:
        logger.info(f"Error in {name}: {e}")
        if on_failure:
            on_failure()
        report_failure_to_container_log(name, traceback.format_exc(), is_test)
        if not is_test:
            raise
    except BaseException as e:
        logger.info(f"BaseException caught: {e}")
        report_failure_to_container_log(name, traceback.format_exc(), is_test)
        if not is_test:
            raise
