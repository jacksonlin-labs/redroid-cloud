UPDATE images
SET name = 'Android ' || android_release
WHERE name = id;
