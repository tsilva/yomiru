DO $baseline$
BEGIN
  RAISE EXCEPTION 'The Yomiru baseline predates Sqitch and cannot be reverted';
END;
$baseline$;
