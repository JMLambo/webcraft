/*
 *  Copyright 2013 Alexey Andreev.
 *
 *  Licensed under the Apache License, Version 2.0 (the "License");
 *  you may not use this file except in compliance with the License.
 *  You may obtain a copy of the License at
 *
 *       http://www.apache.org/licenses/LICENSE-2.0
 *
 *  Unless required by applicable law or agreed to in writing, software
 *  distributed under the License is distributed on an "AS IS" BASIS,
 *  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 *  See the License for the specific language governing permissions and
 *  limitations under the License.
 */
package org.teavm.classlib.java.lang;

import java.io.InputStream;
import java.lang.reflect.Modifier;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import org.teavm.backend.javascript.spi.GeneratedBy;
import org.teavm.backend.javascript.spi.InjectedBy;
import org.teavm.backend.wasm.generate.gc.classes.WasmGCClassFlags;
import org.teavm.classlib.PlatformDetector;
import org.teavm.classlib.impl.reflection.ClassSupport;
import org.teavm.classlib.impl.reflection.GenericMetadata;
import org.teavm.classlib.impl.reflection.GenericMetadataGenerator;
import org.teavm.classlib.java.lang.reflect.TGenericDeclaration;
import org.teavm.classlib.java.lang.reflect.TTypeVariable;
import org.teavm.classlib.impl.reflection.FieldInfoList;
import org.teavm.classlib.impl.reflection.FieldReader;
import org.teavm.classlib.impl.reflection.FieldWriter;
import org.teavm.classlib.impl.reflection.Flags;
import org.teavm.classlib.impl.reflection.JSClass;
import org.teavm.classlib.impl.reflection.JSField;
import org.teavm.classlib.impl.reflection.JSMethodMember;
import org.teavm.classlib.impl.reflection.MethodCaller;
import org.teavm.classlib.impl.reflection.MethodInfoList;
import org.teavm.classlib.java.lang.annotation.TAnnotation;
import org.teavm.classlib.java.lang.reflect.TAnnotatedElement;
import org.teavm.classlib.java.lang.reflect.TConstructor;
import org.teavm.classlib.java.lang.reflect.TField;
import org.teavm.classlib.java.lang.reflect.TMethod;
import org.teavm.classlib.java.lang.reflect.TModifier;
import org.teavm.classlib.java.lang.reflect.TType;
import org.teavm.dependency.PluggableDependency;
import org.teavm.interop.Address;
import org.teavm.interop.DelegateTo;
import org.teavm.interop.NoSideEffects;
import org.teavm.interop.Unmanaged;
import org.teavm.jso.core.JSArray;
import org.teavm.platform.Platform;
import org.teavm.platform.PlatformClass;
import org.teavm.platform.PlatformObject;
import org.teavm.platform.PlatformSequence;
import org.teavm.runtime.RuntimeClass;
import org.teavm.runtime.RuntimeObject;

public final class TClass<T> extends TObject implements TAnnotatedElement, TType, TGenericDeclaration {
    private static final TField[] EMPTY_FIELDS = new TField[0];
    private static final TMethod[] EMPTY_METHODS = new TMethod[0];
    private static final TConstructor<?>[] EMPTY_CONSTRUCTORS = new TConstructor<?>[0];
    private static final TClass<?>[] EMPTY_CLASSES = new TClass<?>[0];
    private static final TAnnotation[] EMPTY_ANNOTATIONS = new TAnnotation[0];
    private static final TTypeVariable<?>[] EMPTY_TYPE_VARS = new TTypeVariable<?>[0];
    private static final TModule UNNAMED_MODULE = new TModule();

    private static Map<String, TClass<?>> nameMap;
    String name;
    String simpleName;
    String canonicalName;
    private PlatformClass platformClass;
    private TAnnotation[] annotationsCache;
    private TAnnotation[] declaredAnnotationsCache;
    private Map<TClass<?>, TAnnotation> annotationsByType;
    private TField[] declaredFields;
    private TField[] fields;
    private TConstructor<T>[] declaredConstructors;
    private TMethod[] declaredMethods;
    private TMethod[] publicMethods;
    private static boolean reflectionInitialized;
    private GenericMetadata genericMetadata;

    public GenericMetadata getGenericMetadata() {
        if (genericMetadata == null) {
            genericMetadata = new GenericMetadata();
            try {
                GenericMetadataGenerator.fill((Class<?>) (Object) this, genericMetadata);
            } catch (RuntimeException | Error error) {
                genericMetadata = null;
                throw error;
            }
        }
        return genericMetadata;
    }

    @Override
    @SuppressWarnings("unchecked")
    public TTypeVariable<TClass<T>>[] getTypeParameters() {
        if (isArray() || isPrimitive()) return (TTypeVariable<TClass<T>>[]) (Object) EMPTY_TYPE_VARS;
        var params = getGenericMetadata().parameters;
        return params.length == 0 ? (TTypeVariable<TClass<T>>[]) (Object) EMPTY_TYPE_VARS
                : (TTypeVariable<TClass<T>>[]) (Object) params.clone();
    }

    public TType getGenericSuperclass() {
        if (isPrimitive() || isInterface()) return null;
        if (isArray()) return getSuperclass();
        var metadata = getGenericMetadata();
        if (!metadata.superclassInitialized) {
            GenericMetadataGenerator.fillSuperclass((Class<?>) (Object) this, metadata);
            metadata.superclassInitialized = true;
        }
        var parent = metadata.superclass;
        return parent != null ? (TType) (Object) parent : getSuperclass();
    }

    public TType[] getGenericInterfaces() {
        if (isArray() || isPrimitive()) return getInterfaces();
        var metadata = getGenericMetadata();
        if (!metadata.interfacesInitialized) {
            GenericMetadataGenerator.fillInterfaces((Class<?>) (Object) this, metadata);
            metadata.interfacesInitialized = true;
        }
        var interfaces = metadata.getInterfaces();
        return interfaces.length != 0 ? (TType[]) (Object) interfaces : getInterfaces();
    }

    public boolean isAnonymousClass() {
        return getSimpleName().isEmpty();
    }

    private TClass(PlatformClass platformClass) {
        this.platformClass = platformClass;
        platformClass.setJavaClass(Platform.getPlatformObject(this));
    }

    public static TClass<?> getClass(PlatformClass cls) {
        if (cls == null) {
            return null;
        }
        TClass<?> result = (TClass<?>) (Object) Platform.asJavaClass(cls.getJavaClass());
        if (result == null) {
            result = new TClass<>(cls);
        }
        return result;
    }

    @Override
    public String toString() {
        return (isInterface() ? "interface " : (isPrimitive() ? "" : "class ")) + getName();
    }

    private String obfuscatedToString() {
        return "javaClass@" + identity();
    }

    public PlatformClass getPlatformClass() {
        return platformClass;
    }

    @DelegateTo("isInstanceLowLevel")
    public boolean isInstance(TObject obj) {
        if (PlatformDetector.isWebAssemblyGC()) {
            return obj != null && isAssignableFrom((TClass<?>) (Object) obj.getClass());
        }
        return Platform.isInstance(Platform.getPlatformObject(obj), platformClass);
    }

    @Unmanaged
    private boolean isInstanceLowLevel(RuntimeObject obj) {
        return obj != null && isAssignableFromLowLevel(RuntimeClass.getClass(obj));
    }

    @DelegateTo("isAssignableFromLowLevel")
    public boolean isAssignableFrom(TClass<?> obj) {
        return Platform.isAssignable(obj.getPlatformClass(), platformClass);
    }

    @Unmanaged
    private boolean isAssignableFromLowLevel(RuntimeClass other) {
        return Address.ofObject(this).<RuntimeClass>toStructure().isSupertypeOf.apply(other);
    }

    @Override
    public String getTypeName() {
        return isArray() ? getComponentType().getTypeName() + "[]" : getName();
    }

    public String getName() {
        if (PlatformDetector.isWebAssemblyGC()) {
            var result = getNameImpl();
            if (result == null) {
                if (isArray()) {
                    var componentType = getComponentType();
                    String componentName = componentType.getName();
                    if (componentName != null) {
                        result = componentType.isArray() ? "[" + componentName : "[L" + componentName + ";";
                        setNameImpl(result);
                    }
                } else {
                    result = "$lambda";
                }
            }
            return result;
        } else if (PlatformDetector.isLowLevel()) {
            String result = getNameCache(this);
            if (result == null) {
                result = Platform.getName(platformClass);
                if (result == null) {
                    if (isArray()) {
                        TClass<?> componentType = getComponentType();
                        String componentName = componentType.getName();
                        if (componentName != null) {
                            result = componentType.isArray() ? "[" + componentName : "[L" + componentName + ";";
                        }
                    }
                }
                setNameCache(this, result);
            }
            return result;
        } else {
            if (name == null) {
                name = Platform.getName(platformClass);
            }
            return name;
        }
    }

    @PluggableDependency(ClassDependencyListener.class)
    private native String getNameImpl();

    private native void setNameImpl(String name);

    public String getSimpleName() {
        String simpleName = getSimpleNameCache(this);
        if (simpleName == null) {
            if (isArray()) {
                simpleName = getComponentType().getSimpleName() + "[]";
            } else if (getEnclosingClass() != null) {
                simpleName = PlatformDetector.isWebAssemblyGC()
                    ? getSimpleNameCache(this)
                    : Platform.getSimpleName(platformClass);
                if (simpleName == null) {
                    simpleName = "";
                }
            } else {
                var name = PlatformDetector.isWebAssemblyGC()
                        ? getName()
                        : Platform.getName(platformClass);
                int lastDollar = name.lastIndexOf('$');
                if (lastDollar != -1) {
                    name = name.substring(lastDollar + 1);
                    if (name.charAt(0) >= '0' && name.charAt(0) <= '9') {
                        name = "";
                    }
                } else {
                    int lastDot = name.lastIndexOf('.');
                    if (lastDot != -1) {
                        name = name.substring(lastDot + 1);
                    }
                }
                simpleName = name;
            }
            setSimpleNameCache(this, simpleName);
        }
        return simpleName;
    }

    @DelegateTo("getSimpleNameCacheLowLevel")
    private static String getSimpleNameCache(TClass<?> self) {
        return self.simpleName;
    }

    @Unmanaged
    @PluggableDependency(ClassDependencyListener.class)
    private static RuntimeObject getSimpleNameCacheLowLevel(RuntimeClass self) {
        return self.simpleNameCache;
    }

    @DelegateTo("setSimpleNameCacheLowLevel")
    private static void setSimpleNameCache(TClass<?> self, String value) {
        self.simpleName = value;
    }

    @Unmanaged
    private static void setSimpleNameCacheLowLevel(RuntimeClass self, RuntimeObject object) {
        self.simpleNameCache = object;
    }

    @DelegateTo("getNameCacheLowLevel")
    private static String getNameCache(TClass<?> self) {
        return self.name;
    }

    @Unmanaged
    @PluggableDependency(ClassDependencyListener.class)
    private static RuntimeObject getNameCacheLowLevel(RuntimeClass self) {
        return self.nameCache;
    }

    @DelegateTo("setNameCacheLowLevel")
    private static void setNameCache(TClass<?> self, String value) {
        self.name = value;
    }

    @Unmanaged
    private static void setNameCacheLowLevel(RuntimeClass self, RuntimeObject object) {
        self.nameCache = object;
    }

    public String getCanonicalName() {
        String result = getCanonicalNameCache();
        if (result == null) {
            if (isArray()) {
                String componentName = getComponentType().getCanonicalName();
                if (componentName == null) {
                    return null;
                }
                result = componentName + "[]";
            } else if (getEnclosingClass() != null) {
                if (getDeclaringClass() == null || isSynthetic()) {
                    return null;
                }
                String enclosingName = getDeclaringClass().getCanonicalName();
                if (enclosingName == null) {
                    return null;
                }
                result = enclosingName + "." + getSimpleName();
            } else {
                result = getName();
            }
            setCanonicalNameCache(result);
        }
        return result;
    }

    private boolean isSynthetic() {
        if (PlatformDetector.isWebAssemblyGC()) {
            return (getWasmGCFlags() & WasmGCClassFlags.SYNTHETIC) != 0;
        } else if (PlatformDetector.isJavaScript()) {
            return (platformClass.getMetadata().getAccessLevel() & Flags.SYNTHETIC) != 0;
        } else {
            return (RuntimeClass.getClass(Address.ofObject(this).toStructure()).flags & RuntimeClass.SYNTHETIC) != 0;
        }
    }

    @DelegateTo("getCanonicalNameCacheLowLevel")
    private String getCanonicalNameCache() {
        return canonicalName;
    }

    @Unmanaged
    @PluggableDependency(ClassDependencyListener.class)
    private RuntimeObject getCanonicalNameCacheLowLevel() {
        return Address.ofObject(this).<RuntimeClass>toStructure().canonicalName;
    }

    @DelegateTo("setCanonicalNameCacheLowLevel")
    private void setCanonicalNameCache(String value) {
        canonicalName = value;
    }

    @Unmanaged
    private void setCanonicalNameCacheLowLevel(RuntimeObject object) {
        Address.ofObject(this).<RuntimeClass>toStructure().canonicalName = object;
    }

    public boolean isPrimitive() {
        if (PlatformDetector.isWebAssemblyGC()) {
            return (getWasmGCFlags() & WasmGCClassFlags.PRIMITIVE) != 0;
        }
        return Platform.isPrimitive(platformClass);
    }

    public boolean isArray() {
        if (PlatformDetector.isWebAssemblyGC()) {
            return getComponentType() != null;
        }
        return Platform.getArrayItem(platformClass) != null;
    }

    public boolean isAnnotation() {
        return (getModifiers() & 0x2000) != 0;
    }

    public boolean isEnum() {
        if (PlatformDetector.isWebAssemblyGC()) {
            return (getWasmGCFlags() & WasmGCClassFlags.ENUM) != 0
                    && getSuperclass() == (Object) Enum.class;
        }
        return Platform.isEnum(platformClass);
    }

    public boolean isInterface() {
        if (PlatformDetector.isWebAssemblyGC()) {
            return (getWasmGCFlags() & WasmGCClassFlags.INTERFACE) != 0;
        }
        return (platformClass.getMetadata().getFlags() & Flags.INTERFACE) != 0;

    }

    public boolean isLocalClass() {
        if (PlatformDetector.isWebAssemblyGC()) {
            return (getWasmGCFlags() & WasmGCClassFlags.SYNTHETIC) != 0 && getEnclosingClass() != null;
        }
        return (platformClass.getMetadata().getFlags() & Flags.SYNTHETIC) != 0 && getEnclosingClass() != null;
    }

    public boolean isMemberClass() {
        return getDeclaringClass() != null;
    }

    private native int getWasmGCFlags();

    @PluggableDependency(ClassGenerator.class)
    public TClass<?> getComponentType() {
        return getClass(Platform.getArrayItem(platformClass));
    }

    private TField[] getDeclaredFieldsInternal() {
        if (isPrimitive() || isArray()) {
            return EMPTY_FIELDS;
        }
        if (declaredFields == null) {
            initReflection();
            if (PlatformDetector.isJavaScript()) {
                JSClass jsClass = (JSClass) getPlatformClass().getMetadata();
                JSArray<JSField> jsFields = jsClass.getFields();
                int len = jsFields.getLength();
                if (len == 0) {
                    declaredFields = EMPTY_FIELDS;
                } else {
                    declaredFields = new TField[len];
                    for (int i = 0; i < len; ++i) {
                        JSField jsField = jsFields.get(i);
                        declaredFields[i] = new TField(this, jsField.getName(), jsField.getModifiers(),
                                jsField.getAccessLevel(), TClass.getClass(jsField.getType()),
                                FieldReader.forJs(jsField.getGetter()),
                                FieldWriter.forJs(jsField.getSetter()),
                                (TAnnotation[]) (Object) jsField.getAnnotations());
                    }
                }
            } else {
                var infoList = getDeclaredFieldsImpl();
                if (infoList == null || infoList.count() == 0) {
                    declaredFields = EMPTY_FIELDS;
                } else {
                    int len = infoList.count();
                    declaredFields = new TField[len];
                    for (var i = 0; i < len; ++i) {
                        var fieldInfo = infoList.get(i);
                        declaredFields[i] = new TField(this, fieldInfo.name(), fieldInfo.modifiers(),
                                fieldInfo.accessLevel(), (TClass<?>) (Object) fieldInfo.type(),
                                fieldInfo.reader(), fieldInfo.writer(),
                                (TAnnotation[]) (Object) fieldInfo.annotations());
                    }
                }
            }
        }
        return declaredFields;
    }

    public TField[] getDeclaredFields() throws TSecurityException {
        TField[] result = getDeclaredFieldsInternal();
        return result.length == 0 ? EMPTY_FIELDS : result.clone();
    }

    private native FieldInfoList getDeclaredFieldsImpl();

    private static void initReflection() {
        if (!reflectionInitialized) {
            reflectionInitialized = true;
            createMetadata();
        }
    }

    @GeneratedBy(ClassGenerator.class)
    @NoSideEffects
    private static native void createMetadata();

    public TField[] getFields() throws TSecurityException {
        if (isPrimitive() || isArray()) {
            return EMPTY_FIELDS;
        }

        if (fields == null) {
            List<TField> fieldList = new ArrayList<>();
            Set<TClass<?>> visited = new HashSet<>();
            for (TClass<?> cls = this; cls != null; cls = cls.getSuperclass()) {
                collectPublicFields(cls, fieldList, visited);
            }

            fields = fieldList.isEmpty() ? EMPTY_FIELDS : fieldList.toArray(new TField[fieldList.size()]);
        }
        return fields.length == 0 ? EMPTY_FIELDS : fields.clone();
    }

    public TField getDeclaredField(String name) throws TNoSuchFieldException {
        for (TField field : getDeclaredFieldsInternal()) {
            if (field.getName().equals(name)) {
                return field;
            }
        }
        throw new TNoSuchFieldException();
    }

    public TField getField(String name) throws TNoSuchFieldException {
        for (TField field : getDeclaredFieldsInternal()) {
            if (TModifier.isPublic(field.getModifiers()) && field.getName().equals(name)) {
                return field;
            }
        }
        TField result = findField(name, new HashSet<>());
        if (result == null) {
            throw new TNoSuchFieldException();
        }
        return result;
    }

    private TField findField(String name, Set<TClass<?>> visited) {
        if (!visited.add(this)) {
            return null;
        }

        for (TField field : getDeclaredFieldsInternal()) {
            if (TModifier.isPublic(field.getModifiers()) && field.getName().equals(name)) {
                return field;
            }
        }

        for (TClass<?> iface : getInterfacesInternal()) {
            TField field = iface.findField(name, visited);
            if (field != null) {
                return field;
            }
        }

        TClass<?> superclass = getSuperclass();
        if (superclass != null) {
            TField field = superclass.findField(name, visited);
            if (field != null) {
                return field;
            }
        }

        return null;
    }

    @InjectedBy(ClassGenerator.class)
    @PluggableDependency(ClassGenerator.class)
    public native PlatformObject newEmptyInstance();

    @SuppressWarnings({ "raw", "unchecked" })
    public TConstructor<?>[] getDeclaredConstructors() throws TSecurityException {
        TConstructor<?>[] result = getDeclaredConstructorsInternal();
        return result.length == 0 ? EMPTY_CONSTRUCTORS : result.clone();
    }

    public int getDeclaredConstructorCount() throws TSecurityException {
        return getDeclaredConstructorsInternal().length;
    }

    @SuppressWarnings({ "raw", "unchecked" })
    public TConstructor<T> getConstructor0(boolean publicOnly) throws TNoSuchMethodException {
        for (TConstructor<?> constructor : getDeclaredConstructorsInternal()) {
            if (constructor.getParameterCount() == 0
                    && (!publicOnly || TModifier.isPublic(constructor.getModifiers()))) {
                return (TConstructor<T>) constructor;
            }
        }
        throw new TNoSuchMethodException();
    }

    @SuppressWarnings({ "raw", "unchecked" })
    private TConstructor<?>[] getDeclaredConstructorsInternal() throws TSecurityException {
        if (isPrimitive() || isArray()) {
            return EMPTY_CONSTRUCTORS;
        }

        if (declaredConstructors == null) {
            initReflection();
            if (PlatformDetector.isJavaScript()) {
                JSClass jsClass = (JSClass) getPlatformClass().getMetadata();
                JSArray<JSMethodMember> jsMethods = jsClass.getMethods();
                int total = jsMethods.getLength();
                TConstructor<T>[] tmp = new TConstructor[total];
                int count = 0;
                for (int i = 0; i < total; ++i) {
                    JSMethodMember jsMethod = jsMethods.get(i);
                    if (!jsMethod.getName().equals("<init>")) {
                        continue;
                    }
                    PlatformSequence<PlatformClass> jsParameterTypes = jsMethod.getParameterTypes();
                    int pLen = jsParameterTypes.getLength();
                    TClass<?>[] parameterTypes = pLen == 0 ? EMPTY_CLASSES : new TClass<?>[pLen];
                    for (int j = 0; j < pLen; ++j) {
                        parameterTypes[j] = getClass(jsParameterTypes.get(j));
                    }
                    tmp[count++] = new TConstructor<>(this, jsMethod.getName(),
                            jsMethod.getModifiers(), jsMethod.getAccessLevel(), parameterTypes,
                            MethodCaller.forJs(jsMethod.getCallable()), null,
                            MethodCaller.forJs(jsMethod.getParameterAnnotations()));
                }
                declaredConstructors = count == 0 ? (TConstructor<T>[]) EMPTY_CONSTRUCTORS
                        : (count == total ? tmp : Arrays.copyOf(tmp, count));
            } else {
                var methodInfoList = getDeclaredMethodsImpl();
                if (methodInfoList == null || methodInfoList.count() == 0) {
                    declaredConstructors = (TConstructor<T>[]) EMPTY_CONSTRUCTORS;
                } else {
                    int total = methodInfoList.count();
                    TConstructor<T>[] tmp = new TConstructor[total];
                    int count = 0;
                    for (int i = 0; i < total; ++i) {
                        var methodInfo = methodInfoList.get(i);
                        if (!methodInfo.name().equals("<init>")) {
                            continue;
                        }
                        var paramTypeInfoList = methodInfo.parameterTypes();
                        int pLen = paramTypeInfoList.count();
                        var parameterTypes = pLen == 0 ? EMPTY_CLASSES : new TClass<?>[pLen];
                        for (int j = 0; j < pLen; ++j) {
                            parameterTypes[j] = (TClass<?>) (Object) paramTypeInfoList.get(j);
                        }
                        tmp[count++] = new TConstructor<>(this, methodInfo.name(),
                                methodInfo.modifiers(), methodInfo.accessLevel(), parameterTypes,
                                methodInfo.caller(), (TAnnotation[]) (Object) methodInfo.annotations(),
                                methodInfo.parameterAnnotations());
                    }
                    declaredConstructors = count == 0 ? (TConstructor<T>[]) EMPTY_CONSTRUCTORS
                            : (count == total ? tmp : Arrays.copyOf(tmp, count));
                }
            }
        }
        return declaredConstructors;
    }

    public TConstructor<?>[] getConstructors() throws TSecurityException {
        TConstructor<?>[] declared = getDeclaredConstructorsInternal();
        if (declared.length == 0) {
            return EMPTY_CONSTRUCTORS;
        }
        TConstructor<?>[] constructors = new TConstructor<?>[declared.length];

        int sz = 0;
        for (TConstructor<?> constructor : declared) {
            if (TModifier.isPublic(constructor.getModifiers())) {
                constructors[sz++] = constructor;
            }
        }

        if (sz == 0) {
            return EMPTY_CONSTRUCTORS;
        }
        if (sz < constructors.length) {
            constructors = Arrays.copyOf(constructors, sz);
        }

        return constructors;
    }

    @SuppressWarnings({ "raw", "unchecked" })
    public TConstructor<T> getDeclaredConstructor(TClass<?>... parameterTypes)
            throws TSecurityException, TNoSuchMethodException {
        for (TConstructor<?> constructor : getDeclaredConstructorsInternal()) {
            if (Arrays.equals(constructor.getParameterTypes(), parameterTypes)) {
                return (TConstructor<T>) constructor;
            }
        }
        throw new TNoSuchMethodException();
    }

    @SuppressWarnings({ "raw", "unchecked" })
    public TConstructor<T> getConstructor(TClass<?>... parameterTypes)
            throws TSecurityException, TNoSuchMethodException {
        for (TConstructor<?> constructor : getDeclaredConstructorsInternal()) {
            if (TModifier.isPublic(constructor.getModifiers())
                    && Arrays.equals(constructor.getParameterTypes(), parameterTypes)) {
                return (TConstructor<T>) constructor;
            }
        }
        throw new TNoSuchMethodException();
    }

    private static void collectPublicFields(TClass<?> iface, List<TField> fields, Set<TClass<?>> visited) {
        if (!visited.add(iface)) {
            return;
        }
        for (TField field : iface.getDeclaredFieldsInternal()) {
            if (Modifier.isPublic(field.getModifiers())) {
                fields.add(field);
            }
        }
        for (TClass<?> superInterface : iface.getInterfacesInternal()) {
            collectPublicFields(superInterface, fields, visited);
        }
    }

    private TMethod[] getDeclaredMethodsInternal() {
        if (isPrimitive() || isArray()) {
            return EMPTY_METHODS;
        }
        if (declaredMethods == null) {
            initReflection();
            if (PlatformDetector.isJavaScript()) {
                JSClass jsClass = (JSClass) getPlatformClass().getMetadata();
                JSArray<JSMethodMember> jsMethods = jsClass.getMethods();
                int total = jsMethods.getLength();
                TMethod[] tmp = new TMethod[total];
                int count = 0;
                for (int i = 0; i < total; ++i) {
                    JSMethodMember jsMethod = jsMethods.get(i);
                    if (jsMethod.getName().equals("<init>") || jsMethod.getName().equals("<clinit>")) {
                        continue;
                    }
                    PlatformSequence<PlatformClass> jsParameterTypes = jsMethod.getParameterTypes();
                    int pLen = jsParameterTypes.getLength();
                    TClass<?>[] parameterTypes = pLen == 0 ? EMPTY_CLASSES : new TClass<?>[pLen];
                    for (int j = 0; j < pLen; ++j) {
                        parameterTypes[j] = getClass(jsParameterTypes.get(j));
                    }
                    TClass<?> returnType = getClass(jsMethod.getReturnType());
                    tmp[count++] = new TMethod(this, jsMethod.getName(), jsMethod.getModifiers(),
                            jsMethod.getAccessLevel(), returnType, parameterTypes,
                            MethodCaller.forJs(jsMethod.getCallable()), null,
                            MethodCaller.forJs(jsMethod.getDefaultValue()),
                            MethodCaller.forJs(jsMethod.getParameterAnnotations()));
                }
                declaredMethods = count == 0 ? EMPTY_METHODS
                        : (count == total ? tmp : Arrays.copyOf(tmp, count));
            } else {
                var methodInfoList = getDeclaredMethodsImpl();
                if (methodInfoList == null || methodInfoList.count() == 0) {
                    declaredMethods = EMPTY_METHODS;
                } else {
                    int total = methodInfoList.count();
                    TMethod[] tmp = new TMethod[total];
                    int count = 0;
                    for (int i = 0; i < total; ++i) {
                        var methodInfo = methodInfoList.get(i);
                        if (methodInfo.name().equals("<init>") || methodInfo.name().equals("<clinit>")) {
                            continue;
                        }
                        var paramTypeInfoList = methodInfo.parameterTypes();
                        int pLen = paramTypeInfoList.count();
                        var parameterTypes = pLen == 0 ? EMPTY_CLASSES : new TClass<?>[pLen];
                        for (int j = 0; j < pLen; ++j) {
                            parameterTypes[j] = (TClass<?>) (Object) paramTypeInfoList.get(j);
                        }
                        var returnType = methodInfo.returnType();
                        tmp[count++] = new TMethod(this, methodInfo.name(), methodInfo.modifiers(),
                                methodInfo.accessLevel(), (TClass<?>) (Object) returnType, parameterTypes,
                                methodInfo.caller(), (TAnnotation[]) (Object) methodInfo.annotations(),
                                methodInfo.defaultValue(), methodInfo.parameterAnnotations());
                    }
                    declaredMethods = count == 0 ? EMPTY_METHODS
                            : (count == total ? tmp : Arrays.copyOf(tmp, count));
                }
            }
        }
        return declaredMethods;
    }

    public TMethod[] getDeclaredMethods() {
        TMethod[] result = getDeclaredMethodsInternal();
        return result.length == 0 ? EMPTY_METHODS : result.clone();
    }

    private native MethodInfoList getDeclaredMethodsImpl();

    public TMethod getDeclaredMethod(String name, TClass<?>... parameterTypes) throws TNoSuchMethodException,
            TSecurityException {
        TMethod bestFit = null;
        for (TMethod method : getDeclaredMethodsInternal()) {
            if (method.getName().equals(name) && Arrays.equals(method.getParameterTypes(), parameterTypes)) {
                if (bestFit == null || bestFit.getReturnType().isAssignableFrom(method.getReturnType())) {
                    bestFit = method;
                }
            }
        }
        if (bestFit == null) {
            throw new TNoSuchMethodException();
        }
        return bestFit;
    }

    private TMethod[] getMethodsInternal() throws TSecurityException {
        if (publicMethods == null) {
            Map<MethodSignature, TMethod> methods = new HashMap<>();
            findMethods(this, methods, new HashSet<>());
            publicMethods = methods.isEmpty() ? EMPTY_METHODS : methods.values().toArray(new TMethod[methods.size()]);
        }
        return publicMethods;
    }

    public TMethod[] getMethods() throws TSecurityException {
        TMethod[] result = getMethodsInternal();
        return result.length == 0 ? EMPTY_METHODS : result.clone();
    }

    public TMethod getMethod(String name, TClass<?>... parameterTypes) throws TNoSuchMethodException,
            TSecurityException {
        TMethod method = null;
        if (publicMethods != null) {
            for (TMethod m : publicMethods) {
                if (m.getName().equals(name) && Arrays.equals(m.getParameterTypes(), parameterTypes)) {
                    if (method == null || method.getReturnType().isAssignableFrom(m.getReturnType())) {
                        method = m;
                    }
                }
            }
        } else {
            method = findMethod(this, null, name, parameterTypes, new HashSet<>());
        }
        if (method == null) {
            throw new TNoSuchMethodException();
        }
        return method;
    }

    private static void findMethods(TClass<?> cls, Map<MethodSignature, TMethod> methods, Set<TClass<?>> visited) {
        if (!visited.add(cls)) {
            return;
        }
        for (TMethod method : cls.getDeclaredMethodsInternal()) {
            if (TModifier.isPublic(method.getModifiers())) {
                MethodSignature signature = new MethodSignature(method.getName(), method.getParameterTypes(),
                        method.getReturnType());
                if (!methods.containsKey(signature)) {
                    methods.put(signature, method);
                }
            }
        }

        if (!cls.isInterface()) {
            TClass<?> superclass = cls.getSuperclass();
            if (superclass != null) {
                findMethods(superclass, methods, visited);
            }
        }

        for (TClass<?> iface : cls.getInterfacesInternal()) {
            findMethods(iface, methods, visited);
        }
    }

    private static TMethod findMethod(TClass<?> cls, TMethod current, String name, TClass<?>[] parameterTypes,
            Set<TClass<?>> visited) {
        if (!visited.add(cls)) {
            return current;
        }
        for (TMethod method : cls.getDeclaredMethodsInternal()) {
            if (TModifier.isPublic(method.getModifiers()) && method.getName().equals(name)
                    && Arrays.equals(method.getParameterTypes(), parameterTypes)) {
                if (current == null || current.getReturnType().isAssignableFrom(method.getReturnType())) {
                    current = method;
                }
            }
        }

        if (!cls.isInterface()) {
            TClass<?> superclass = cls.getSuperclass();
            if (superclass != null) {
                current = findMethod(superclass, current, name, parameterTypes, visited);
            }
        }

        for (TClass<?> iface : cls.getInterfacesInternal()) {
            current = findMethod(iface, current, name, parameterTypes, visited);
        }

        return current;
    }

    private static final class MethodSignature {
        private final String name;
        private final TClass<?>[] parameterTypes;
        private final TClass<?> returnType;

        MethodSignature(String name, TClass<?>[] parameterTypes, TClass<?> returnType) {
            this.name = name;
            this.parameterTypes = parameterTypes;
            this.returnType = returnType;
        }

        @Override
        public boolean equals(Object o) {
            if (this == o) {
                return true;
            }
            if (!(o instanceof MethodSignature)) {
                return false;
            }
            MethodSignature that = (MethodSignature) o;
            return Objects.equals(name, that.name) && Arrays.equals(parameterTypes, that.parameterTypes)
                    && Objects.equals(returnType, that.returnType);
        }

        @Override
        public int hashCode() {
            return Objects.hash(name, Arrays.hashCode(parameterTypes), returnType);
        }
    }

    public int getModifiers() {
        if (PlatformDetector.isJavaScript()) {
            int flags = platformClass.getMetadata().getFlags();
            int accessLevel = platformClass.getMetadata().getAccessLevel();
            return Flags.getModifiers(flags, accessLevel);
        } else if (PlatformDetector.isWebAssemblyGC()) {
            int flags = getWasmGCFlags();
            return (flags & WasmGCClassFlags.JVM_FLAGS_MASK)
                    | ((flags & WasmGCClassFlags.ENUM) << 2)
                    | (flags & WasmGCClassFlags.ANNOTATION)
                    | ((flags & WasmGCClassFlags.SYNTHETIC) >>> 2);
        } else {
            return 0;
        }
    }

    public boolean desiredAssertionStatus() {
        return true;
    }

    @SuppressWarnings("unchecked")
    @PluggableDependency(ClassGenerator.class)
    public TClass<? super T> getSuperclass() {
        return (TClass<? super T>) getClass(platformClass.getMetadata().getSuperclass());
    }

    @SuppressWarnings("unchecked")
    private TClass<? super T>[] getInterfacesInternal() {
        if (PlatformDetector.isWebAssemblyGC()) {
            var result = getInterfacesImpl();
            return result != null && result.length != 0 ? result : (TClass<? super T>[]) EMPTY_CLASSES;
        }
        return getInterfaces();
    }

    @SuppressWarnings("unchecked")
    @PluggableDependency(ClassGenerator.class)
    public TClass<? super T>[] getInterfaces() {
        if (PlatformDetector.isWebAssemblyGC()) {
            var result = getInterfacesImpl();
            return result != null && result.length != 0 ? result.clone() : (TClass<? super T>[]) EMPTY_CLASSES;
        } else {
            PlatformSequence<PlatformClass> supertypes = platformClass.getMetadata().getSupertypes();
            int len = supertypes.getLength();
            if (len == 0) {
                return (TClass<? super T>[]) EMPTY_CLASSES;
            }
            TClass<? super T>[] filteredSupertypes = (TClass<? super T>[]) new TClass<?>[len];
            int j = 0;
            PlatformClass superCls = platformClass.getMetadata().getSuperclass();
            for (int i = 0; i < len; ++i) {
                if (supertypes.get(i) != superCls) {
                    filteredSupertypes[j++] = (TClass<? super T>) getClass(supertypes.get(i));
                }
            }
            if (j == 0) {
                return (TClass<? super T>[]) EMPTY_CLASSES;
            }
            if (filteredSupertypes.length > j) {
                filteredSupertypes = Arrays.copyOf(filteredSupertypes, j);
            }
            return filteredSupertypes;
        }
    }

    private native TClass<? super T>[] getInterfacesImpl();

    @SuppressWarnings("unchecked")
    public T[] getEnumConstants() {
        if (!isEnum()) {
            return null;
        }
        if (PlatformDetector.isWebAssemblyGC()) {
            return (T[]) ClassSupport.getEnumConstants((Class<?>) (Object) this);
        } else {
            Platform.initClass(platformClass);
            return (T[]) Platform.getEnumConstants(platformClass).clone();
        }
    }

    @SuppressWarnings("unchecked")
    public T cast(TObject obj) {
        if (obj != null && !isAssignableFrom((TClass<?>) (Object) obj.getClass())) {
            throw new TClassCastException(obj.getClass().getName() + " is not subtype of " + getName());
        }
        return (T) obj;
    }

    public TClassLoader getClassLoader() {
        return TClassLoader.getSystemClassLoader();
    }

    public static TClass<?> forName(TString name) throws TClassNotFoundException {
        return forName(name, true, null);
    }

    private static TClass<?> findClass(TString name) throws TClassNotFoundException {
        Objects.requireNonNull(name);
        if (PlatformDetector.isJavaScript()) {
            PlatformClass cls = Platform.lookupClass(name.toString(), false);
            if (cls == null) {
                throw new TClassNotFoundException();
            }
            return getClass(cls);
        } else {
            if (nameMap == null) {
                fillNameMap();
            }
            var result = nameMap.get((String) (Object) name);
            if (result == null) {
                throw new TClassNotFoundException((String) (Object) name);
            }
            return result;
        }
    }

    private static void fillNameMap() {
        nameMap = new HashMap<>();
        var cls = last();
        while (cls != null) {
            var name = cls.getNameImpl();
            if (name != null) {
                nameMap.put(name, cls);
            }
            cls = cls.previous();
        }
    }

    @PluggableDependency(ClassDependencyListener.class)
    private static native TClass<?> last();

    @PluggableDependency(ClassDependencyListener.class)
    private native TClass<?> previous();

    @SuppressWarnings("unused")
    public static TClass<?> forName(TString name, boolean initialize, TClassLoader loader)
            throws TClassNotFoundException {
        var result = findClass(name);
        result.initialize(initialize);
        return result;
    }

    void initialize(boolean enabled) throws TClassNotFoundException {
        if (isPrimitive()) throw new TClassNotFoundException(getName());
        if (enabled) initialize();
    }

    @PluggableDependency(ClassDependencyListener.class)
    public void initialize() {
        if (isArray() || isPrimitive()) return;
        if (PlatformDetector.isJavaScript()) {
            Platform.initClass(platformClass);
        } else {
            initializeImpl();
        }
    }

    private native void initializeImpl();

    @SuppressWarnings({ "unchecked", "unused" })
    public T newInstance() throws TInstantiationException, TIllegalAccessException {
        Object instance;
        if (PlatformDetector.isJavaScript()) {
            instance = Platform.newInstance(platformClass);
        } else {
            initReflection();
            instance = newInstanceImpl();
        }
        if (instance == null) {
            throw new TInstantiationException();
        }
        return (T) instance;
    }

    private native Object newInstanceImpl();

    private native TClass<?> getDeclaringClassImpl();

    public TClass<?>[] getDeclaredClasses() {
        if (isPrimitive() || isArray()) {
            return EMPTY_CLASSES;
        }
        return (TClass<?>[]) (Object) GenericMetadataGenerator.declaredClasses((Class<?>) (Object) this);
    }

    public TClass<?> getDeclaringClass() {
        if (PlatformDetector.isWebAssemblyGC()) return getDeclaringClassImpl();
        PlatformClass result = Platform.getDeclaringClass(getPlatformClass());
        return result != null ? getClass(result) : null;
    }

    private native TClass<?> getEnclosingClassImpl();

    public TClass<?> getEnclosingClass() {
        if (PlatformDetector.isWebAssemblyGC()) return getEnclosingClassImpl();
        PlatformClass result = Platform.getEnclosingClass(getPlatformClass());
        return result != null ? getClass(result) : null;
    }

    @SuppressWarnings("unchecked")
    public <U> TClass<? extends U> asSubclass(TClass<U> clazz) {
        if (!clazz.isAssignableFrom(this)) {
            throw new TClassCastException();
        }
        return (TClass<? extends U>) this;
    }

    @Override
    public boolean isAnnotationPresent(TClass<? extends TAnnotation> annotationClass) {
        Objects.requireNonNull(annotationClass);
        ensureAnnotationsByType();
        return annotationsByType.containsKey(annotationClass);
    }

    @SuppressWarnings("unchecked")
    @Override
    public <S extends TAnnotation> S getAnnotation(TClass<S> annotationClass) {
        Objects.requireNonNull(annotationClass);
        ensureAnnotationsByType();
        return (S) annotationsByType.get(annotationClass);
    }

    private TAnnotation[] getAnnotationsInternal() {
        if (annotationsCache == null) {
            TClass<?> cls = this;
            var initial = true;
            LinkedHashMap<Class<?>, TAnnotation> map = null;
            while (cls != null) {
                for (var annot : cls.getDeclaredAnnotationsInternal()) {
                    if (initial || isInherited(annot)) {
                        if (map == null) {
                            map = new LinkedHashMap<>();
                        }
                        map.putIfAbsent(annot.annotationType(), annot);
                    }
                }
                cls = cls.getSuperclass();
                initial = false;
            }
            annotationsCache = map == null ? EMPTY_ANNOTATIONS : map.values().toArray(new TAnnotation[map.size()]);
        }
        return annotationsCache;
    }

    @Override
    public TAnnotation[] getAnnotations() {
        TAnnotation[] result = getAnnotationsInternal();
        return result.length == 0 ? EMPTY_ANNOTATIONS : result.clone();
    }

    @Override
    public <S extends TAnnotation> S[] getAnnotationsByType(Class<S> annotationClass) {
        var annotations = getDeclaredAnnotationsByType(annotationClass);
        if (annotations.length == 0 && isInherited((TClass<?>) (Object) annotationClass)) {
            var parent = getSuperclass();
            if (parent != null) {
                return parent.getAnnotationsByType(annotationClass);
            }
        }
        return annotations;
    }

    private static boolean isInherited(TAnnotation annot) {
        return isInherited((TClass<?>) (Object) annot.annotationType());
    }

    private static boolean isInherited(TClass<?> annotationClass) {
        if (PlatformDetector.isWebAssemblyGC()) {
            var flags = annotationClass.getWasmGCFlags();
            return (flags & WasmGCClassFlags.INHERITED_ANNOTATIONS) != 0;
        } else {
            var platformClass = annotationClass.platformClass;
            return (platformClass.getMetadata().getFlags() & Flags.INHERITED_ANNOTATION) != 0;
        }
    }

    private TAnnotation[] getDeclaredAnnotationsInternal() {
        if (declaredAnnotationsCache == null) {
            if (PlatformDetector.isWebAssemblyGC()) {
                declaredAnnotationsCache = getDeclaredAnnotationsImpl();
            } else {
                declaredAnnotationsCache = (TAnnotation[]) Platform.getAnnotations(getPlatformClass());
            }
            if (declaredAnnotationsCache == null || declaredAnnotationsCache.length == 0) {
                declaredAnnotationsCache = EMPTY_ANNOTATIONS;
            }
        }
        return declaredAnnotationsCache;
    }

    @Override
    public TAnnotation[] getDeclaredAnnotations() {
        TAnnotation[] result = getDeclaredAnnotationsInternal();
        return result.length == 0 ? EMPTY_ANNOTATIONS : result.clone();
    }

    private native TAnnotation[] getDeclaredAnnotationsImpl();

    private void ensureAnnotationsByType() {
        if (annotationsByType != null) {
            return;
        }
        TAnnotation[] all = getAnnotationsInternal();
        if (all.length == 0) {
            annotationsByType = java.util.Collections.emptyMap();
            return;
        }
        annotationsByType = new HashMap<>(all.length * 2);
        for (TAnnotation annot : all) {
            annotationsByType.put((TClass<?>) (Object) annot.annotationType(), annot);
        }
    }

    public InputStream getResourceAsStream(String name) {
        if (name.startsWith("/")) {
            return getClassLoader().getResourceAsStream(name.substring(1));
        }

        TClass<?> cls = this;
        while (cls.isArray()) {
            cls = cls.getComponentType();
        }
        String prefix = cls.getName().toString();
        int index = prefix.lastIndexOf('.');
        if (index >= 0) {
            name = prefix.substring(0, index + 1).replace('.', '/') + name;
        }

        return getClassLoader().getResourceAsStream(name);
    }

    public TPackage getPackage() {
        String name = (String) (Object) getName();
        name = name.substring(0, name.lastIndexOf('.') + 1);
        return TPackage.getPackage(name);
    }

    // ---- Browser-port additions on top of the browserport.1 classlib TClass ----

    // java.lang.Class.getPackageName: cuts at the last dot (right for ordinary classes).
    public String getPackageName() {
        String name = getName();
        if (name == null) {
            return "";
        }
        int lastDot = name.lastIndexOf('.');
        return lastDot < 0 ? "" : name.substring(0, lastDot);
    }

    // Nothing is jar-signed here; ModCheck.identify calls this from the client constructor.
    public TObject[] getSigners() {
        return null;
    }

    // There is no code source for a JS/Wasm bundle.
    public org.teavm.classlib.java.security.TProtectionDomain getProtectionDomain() {
        return null;
    }

    public TModule getModule() {
        return UNNAMED_MODULE;
    }

    public boolean isRecord() {
        return false;
    }

    public boolean isHidden() {
        return false;
    }

    public java.net.URL getResource(String name) {
        return null;
    }
}
